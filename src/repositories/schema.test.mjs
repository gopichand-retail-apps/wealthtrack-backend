import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import {
  createFinanceRepository,
  upgradeSchema,
} from '../finance.repository.mjs';
import { loadModel } from '../server.mjs';

const legacySchemaSql = `
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
    currency TEXT NOT NULL, opening_balance_cents INTEGER NOT NULL,
    display_order INTEGER NOT NULL
  );
  CREATE TABLE categories (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, display_order INTEGER NOT NULL
  );
  CREATE TABLE transactions (
    id TEXT PRIMARY KEY, occurred_at TEXT NOT NULL, description TEXT NOT NULL,
    category_id TEXT NOT NULL REFERENCES categories(id),
    account_id TEXT NOT NULL REFERENCES accounts(id),
    amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, source TEXT NOT NULL
  );
  CREATE TABLE budgets (
    id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES categories(id),
    limit_cents INTEGER NOT NULL, display_order INTEGER NOT NULL
  );
  CREATE TABLE goals (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, saved_cents INTEGER NOT NULL,
    target_cents INTEGER NOT NULL, target_date TEXT NOT NULL,
    display_order INTEGER NOT NULL
  );
  CREATE TABLE recurring_bills (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    category_id TEXT NOT NULL REFERENCES categories(id),
    amount_cents INTEGER NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id),
    cadence TEXT NOT NULL, next_due TEXT NOT NULL, display_order INTEGER NOT NULL
  );
  CREATE TABLE import_batches (
    idempotency_key TEXT PRIMARY KEY, imported_at TEXT NOT NULL,
    rows_added INTEGER NOT NULL, total_net_cents INTEGER NOT NULL,
    payload_digest TEXT
  );
  CREATE TABLE activity_events (
    id TEXT PRIMARY KEY, event_name TEXT NOT NULL, occurred_at TEXT NOT NULL
  );
`;

function createLegacyDatabase(filePath) {
  using db = new DatabaseSync(filePath);
  db.exec(legacySchemaSql);
  seedLegacyAccountsAndTx(db);
  seedLegacyPlansAndBatches(db);
  return transactionTotals(db);
}

function transactionTotals(db) {
  return db
    .prepare(
      'SELECT currency, SUM(amount_cents) AS net FROM transactions GROUP BY currency ORDER BY currency',
    )
    .all();
}

function seedLegacyAccountsAndTx(db) {
  const insertAccount = db.prepare(
    'INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?)',
  );
  insertAccount.run(
    'legacy-usd',
    'Legacy Checking',
    'checking',
    'USD',
    150000,
    1,
  );
  insertAccount.run('legacy-eur', 'Travel Card', 'credit', 'EUR', -2500, 2);
  const insertCat = db.prepare('INSERT INTO categories VALUES (?, ?, ?)');
  insertCat.run('groceries', 'expense', 1);
  insertCat.run('income', 'income', 2);
  const insertTx = db.prepare(
    'INSERT INTO transactions VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insertTx.run(
    'tx-1',
    '2026-10-20T12:00:00.000Z',
    'Legacy Market',
    'groceries',
    'legacy-usd',
    -4550,
    'USD',
    'csv',
  );
  insertTx.run(
    'tx-2',
    '2026-10-21T12:00:00.000Z',
    'Legacy Salary',
    'income',
    'legacy-usd',
    200000,
    'USD',
    'seed',
  );
  insertTx.run(
    'tx-3',
    '2026-10-22T12:00:00.000Z',
    'Cafe Paris',
    'groceries',
    'legacy-eur',
    -1850,
    'EUR',
    'csv',
  );
}

function seedLegacyPlansAndBatches(db) {
  db.prepare('INSERT INTO budgets VALUES (?, ?, ?, ?)').run(
    'b-1',
    'groceries',
    50000,
    1,
  );
  db.prepare('INSERT INTO goals VALUES (?, ?, ?, ?, ?, ?)').run(
    'g-1',
    'Reserve',
    10000,
    50000,
    '2027-01-01',
    1,
  );
  db.prepare('INSERT INTO recurring_bills VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    'rb-1',
    'Utility',
    'groceries',
    8000,
    'legacy-usd',
    'monthly',
    '2026-11-01',
    1,
  );
  db.prepare('INSERT INTO import_batches VALUES (?, ?, ?, ?, ?)').run(
    'legacy-key-1',
    '2026-10-20T12:00:00.000Z',
    2,
    -6400,
    'digest-1',
  );
  db.prepare('INSERT INTO activity_events VALUES (?, ?, ?)').run(
    'ev-1',
    'transactions.imported',
    '2026-10-20T12:00:00.000Z',
  );
}

function temporaryDatabase(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wealthtrack-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, filePath: join(dir, "legacy's sample.sqlite") };
}

function openFinance(filePath) {
  return createFinanceRepository({
    databasePath: filePath,
    model: loadModel(),
    now: new Date('2026-12-06T12:00:00Z'),
    demoPassphrase: null,
  });
}

function backupsIn(dir) {
  return readdirSync(dir).filter((name) => name.includes('.pre-wt01-'));
}

function legacySnapshot(db) {
  return {
    schema: db.prepare('SELECT sql FROM sqlite_schema ORDER BY name').all(),
    transactions: db.prepare('SELECT * FROM transactions ORDER BY id').all(),
  };
}

function assertLegacyBackup(dir, beforeTotals) {
  const backups = backupsIn(dir);
  assert.equal(backups.length, 1);
  assert.match(
    backups[0],
    /^legacy's sample\.pre-wt01-\d{4}-\d{2}-\d{2}T[\d-]{8}\.\d{3}Z\.sqlite$/,
  );
  using backup = new DatabaseSync(join(dir, backups[0]), { readOnly: true });
  assert.equal(
    backup.prepare('PRAGMA integrity_check').get().integrity_check,
    'ok',
  );
  assert.deepEqual(transactionTotals(backup), beforeTotals);
  assert.equal(
    backup
      .prepare("SELECT name FROM sqlite_schema WHERE name = 'households'")
      .get(),
    undefined,
  );
}

test('upgrade of a pre-WT-01 file backs up the legacy schema and preserves Household A totals', (t) => {
  const { dir, filePath } = temporaryDatabase(t);
  const beforeTotals = createLegacyDatabase(filePath);
  openFinance(filePath).close();
  assertLegacyBackup(dir, beforeTotals);

  const verifyDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const households = verifyDb
      .prepare(
        [
          'SELECT DISTINCT household_id AS hid FROM transactions',
          'UNION SELECT DISTINCT household_id FROM accounts',
          'UNION SELECT DISTINCT household_id FROM import_batches',
        ].join(' '),
      )
      .all();
    assert.deepEqual(
      households.map((r) => r.hid),
      ['household-a'],
    );
    const afterTotals = verifyDb
      .prepare(
        [
          'SELECT currency, SUM(amount_cents) AS net FROM transactions',
          'WHERE household_id = ? GROUP BY currency ORDER BY currency',
        ].join(' '),
      )
      .all('household-a');
    assert.deepEqual(afterTotals, beforeTotals);
    const batch = verifyDb
      .prepare('SELECT household_id, payload_digest FROM import_batches')
      .get();
    assert.equal(batch.household_id, 'household-a');
    assert.equal(batch.payload_digest, 'digest-1');
  } finally {
    verifyDb.close();
  }
});

test('a dangling reference aborts startup without changing the legacy file', (t) => {
  const { filePath } = temporaryDatabase(t);
  createLegacyDatabase(filePath);
  let before;
  {
    using db = new DatabaseSync(filePath, {
      enableForeignKeyConstraints: false,
    });
    db.prepare('UPDATE transactions SET account_id = ? WHERE id = ?').run(
      'missing-account',
      'tx-1',
    );
    before = legacySnapshot(db);
  }

  try {
    assert.throws(() => openFinance(filePath), {
      message:
        'Foreign key check failed during schema upgrade in table transactions.',
    });
  } finally {
    using db = new DatabaseSync(filePath, { readOnly: true });
    assert.ok(
      isDeepStrictEqual(legacySnapshot(db), before),
      'The legacy schema and rows changed during the failed upgrade.',
    );
  }
});

test('upgrade checks foreign keys even when enforcement started disabled', () => {
  using db = new DatabaseSync(':memory:');
  db.exec(legacySchemaSql);
  seedLegacyAccountsAndTx(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('UPDATE transactions SET account_id = ? WHERE id = ?').run(
    'missing-account',
    'tx-1',
  );
  const before = legacySnapshot(db);

  assert.throws(() => upgradeSchema(db), { message: /table transactions\./ });
  assert.ok(
    isDeepStrictEqual(legacySnapshot(db), before),
    'The legacy schema and rows changed during the failed upgrade.',
  );
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 0);
});

test('opening an already current database takes no backup', (t) => {
  const { dir, filePath } = temporaryDatabase(t);
  openFinance(filePath).close();
  openFinance(filePath).close();
  assert.deepEqual(backupsIn(dir), []);
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createFinanceRepository } from './finance.repository.mjs';
import { createApiServer, loadModel } from './server.mjs';

const demoPassphrase = 'synthetic-test-passphrase';
const isoDaysAgo = (days, nowMs = Date.now()) =>
  new Date(nowMs - days * 86_400_000).toISOString().slice(0, 10);

async function startAuthServer(
  t,
  { passphrase = demoPassphrase, databasePath = ':memory:', now } = {},
) {
  const previous = process.env.WEALTHTRACK_DEMO_PASSPHRASE;
  if (passphrase === null) delete process.env.WEALTHTRACK_DEMO_PASSPHRASE;
  else process.env.WEALTHTRACK_DEMO_PASSPHRASE = passphrase;
  let api;
  try {
    api = createApiServer({ databasePath, model: loadModel(), now });
  } finally {
    if (previous === undefined) delete process.env.WEALTHTRACK_DEMO_PASSPHRASE;
    else process.env.WEALTHTRACK_DEMO_PASSPHRASE = previous;
  }
  api.server.listen(0, '127.0.0.1');
  await once(api.server, 'listening');
  t.after(() => api.close());
  return `http://127.0.0.1:${api.server.address().port}`;
}

async function signIn(url, profileId, passphrase = demoPassphrase) {
  const response = await fetch(`${url}/api/v1/session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId, passphrase }),
  });
  return {
    status: response.status,
    headers: response.headers,
    body: await response.json(),
  };
}

function authGet(url, path, token) {
  return fetch(`${url}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

function authPost(url, path, token, payload, extraHeaders = {}) {
  return fetch(`${url}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(payload),
  });
}

const legacySchemaSql = `
  PRAGMA foreign_keys = ON;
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
  const db = new DatabaseSync(filePath);
  db.exec(legacySchemaSql);
  seedLegacyAccountsAndTx(db);
  seedLegacyPlansAndBatches(db);
  const beforeTotals = db
    .prepare(
      'SELECT currency, SUM(amount_cents) AS net FROM transactions GROUP BY currency ORDER BY currency',
    )
    .all();
  db.close();
  return beforeTotals;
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

test('upgrade of a pre-WT-01 file keeps Household A totals per currency', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wealthtrack-upgrade-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'legacy.sqlite');
  const beforeTotals = createLegacyDatabase(filePath);
  const repo = createFinanceRepository({
    databasePath: filePath,
    model: loadModel(),
  });
  repo.close();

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

test('profiles stay unseeded unless WEALTHTRACK_DEMO_PASSPHRASE is set', async (t) => {
  const unseededUrl = await startAuthServer(t, { passphrase: null });
  const emptyProfiles = await fetch(`${unseededUrl}/api/v1/profiles`);
  assert.equal(emptyProfiles.status, 200);
  assert.deepEqual(await emptyProfiles.json(), { data: [] });

  const dir = mkdtempSync(join(tmpdir(), 'wealthtrack-profiles-'));
  const dbPath = join(dir, 'seeded.sqlite');
  const seededUrl = await startAuthServer(t, { databasePath: dbPath });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const seededProfiles = await fetch(`${seededUrl}/api/v1/profiles`);
  const list = (await seededProfiles.json()).data;

  assert.equal(seededProfiles.status, 200);
  assert.equal(list.length, 6);
  const byHousehold = new Map();
  for (const profile of list) {
    assert.equal(Object.hasOwn(profile, 'passphraseHash'), false);
    const roles = byHousehold.get(profile.householdId) ?? new Set();
    roles.add(profile.role);
    byHousehold.set(profile.householdId, roles);
  }
  assert.equal(byHousehold.size, 2);
  for (const roles of byHousehold.values()) {
    assert.deepEqual([...roles].sort(), ['owner', 'planner', 'viewer']);
  }
  assertSeededScryptParams(dbPath);
});

function assertSeededScryptParams(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stored = db
      .prepare(
        'SELECT passphrase_hash, scrypt_n, scrypt_r, scrypt_p FROM profiles',
      )
      .all();
    assert.equal(stored.length, 6);
    for (const row of stored) {
      assert.equal(row.scrypt_n, 32768);
      assert.equal(row.scrypt_r, 8);
      assert.equal(row.scrypt_p, 1);
      assert.equal(row.passphrase_hash.includes(demoPassphrase), false);
    }
    assert.equal(new Set(stored.map((r) => r.passphrase_hash)).size, 6);
  } finally {
    db.close();
  }
}

test('requires Bearer auth on business routes while keeping public routes open', async (t) => {
  const url = await startAuthServer(t);
  assert.equal((await fetch(`${url}/api/v1/health`)).status, 200);
  assert.equal((await fetch(`${url}/api/v1/version`)).status, 200);
  for (const path of [
    '/api/v1/me',
    '/api/v1/summary?days=30',
    '/api/v1/accounts',
    '/api/v1/transactions?days=30',
    '/api/v1/budgets',
    '/api/v1/goals',
    '/api/v1/bills',
    '/api/v1/imports/template',
  ]) {
    assert.equal((await authGet(url, path)).status, 401);
  }
  assert.equal(
    (await authPost(url, '/api/v1/imports/preview', null, { csvText: 'x' }))
      .status,
    401,
  );
  assert.equal(
    (
      await authPost(
        url,
        '/api/v1/imports',
        null,
        { csvText: 'x' },
        { 'Idempotency-Key': 'k-anon' },
      )
    ).status,
    401,
  );
});

test('throttles repeated failed sign-ins per profile with Retry-After', async (t) => {
  let currentMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const url = await startAuthServer(t, { now: () => new Date(currentMs) });

  for (let i = 0; i < 5; i += 1) {
    assert.equal(
      (await signIn(url, 'a-owner', 'wrong-passphrase')).status,
      401,
    );
  }
  const throttled = await signIn(url, 'a-owner', demoPassphrase);
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get('retry-after')) >= 1);
  assert.equal((await signIn(url, 'b-owner', demoPassphrase)).status, 201);

  currentMs += 61_000;
  assert.equal((await signIn(url, 'a-owner', demoPassphrase)).status, 201);
});

test('enforces 30m idle expiry, 8h absolute expiry, and revocation', async (t) => {
  let currentMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const url = await startAuthServer(t, { now: () => new Date(currentMs) });
  const token = (await signIn(url, 'a-owner')).body.data.token;
  assert.ok(token.length >= 32);
  const meRes = await authGet(url, '/api/v1/me', token);
  assert.equal(meRes.status, 200);
  assert.equal((await meRes.json()).data.householdId, 'household-a');

  currentMs += 29 * 60_000 + 59_000;
  assert.equal((await authGet(url, '/api/v1/me', token)).status, 200);
  currentMs += 30 * 60_000;
  assert.equal((await authGet(url, '/api/v1/me', token)).status, 401);

  const absToken = (await signIn(url, 'a-planner')).body.data.token;
  for (let step = 0; step < 19; step += 1) {
    currentMs += 25 * 60_000;
    assert.equal((await authGet(url, '/api/v1/me', absToken)).status, 200);
  }
  currentMs += 10 * 60_000;
  assert.equal((await authGet(url, '/api/v1/me', absToken)).status, 401);

  const revToken = (await signIn(url, 'a-owner')).body.data.token;
  const del = await fetch(`${url}/api/v1/session`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${revToken}` },
  });
  assert.equal(del.status, 200);
  assert.equal((await authGet(url, '/api/v1/me', revToken)).status, 401);
});

test('isolates households across reads, lookups, replay, and viewer writes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wealthtrack-isolation-'));
  const dbPath = join(dir, 'iso.sqlite');
  const nowMs = Date.UTC(2026, 11, 6, 12, 0, 0);
  const url = await startAuthServer(t, {
    databasePath: dbPath,
    now: () => new Date(nowMs),
  });
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const aPlanner = (await signIn(url, 'a-planner')).body.data.token;
  const bPlanner = (await signIn(url, 'b-planner')).body.data.token;
  const aViewer = (await signIn(url, 'a-viewer')).body.data.token;
  const { aAcc, bAccountId } = await assertReadIsolation(
    url,
    aPlanner,
    bPlanner,
  );

  const today = isoDaysAgo(1, nowMs);
  const aCsv = [
    'date,description,category,account,amount,currency',
    `${today},Household A coffee,dining,${aAcc[0].id},-15.25,USD`,
  ].join('\n');
  const bCsv = [
    'date,description,category,account,amount,currency',
    `${today},Household B train,transport,${bAccountId},-42.50,USD`,
  ].join('\n');

  await assertSharedKeyIsolation({
    url,
    aPlanner,
    bPlanner,
    aCsv,
    bCsv,
    dbPath,
  });
  await assertViewerDenied(url, aViewer, aCsv);
});

async function assertReadIsolation(url, aPlanner, bPlanner) {
  const aAcc = (await (await authGet(url, '/api/v1/accounts', aPlanner)).json())
    .data;
  const bAcc = (await (await authGet(url, '/api/v1/accounts', bPlanner)).json())
    .data;
  const aSum = (
    await (await authGet(url, '/api/v1/summary?days=30', aPlanner)).json()
  ).data;
  const bSum = (
    await (await authGet(url, '/api/v1/summary?days=30', bPlanner)).json()
  ).data;
  const bAccountId = bAcc[0].id;
  assert.equal(
    aAcc.some((item) => item.id === bAccountId),
    false,
  );
  assert.notEqual(aSum.cashPositionCents, bSum.cashPositionCents);
  assert.equal(
    (
      await authGet(
        url,
        `/api/v1/transactions?days=30&accountId=${bAccountId}`,
        aPlanner,
      )
    ).status,
    404,
  );
  return { aAcc, bAccountId };
}

async function assertViewerDenied(url, aViewer, aCsv) {
  assert.equal(
    (await authPost(url, '/api/v1/imports/preview', aViewer, { csvText: aCsv }))
      .status,
    403,
  );
  assert.equal(
    (
      await authPost(
        url,
        '/api/v1/imports',
        aViewer,
        { csvText: aCsv },
        { 'Idempotency-Key': 'v-1' },
      )
    ).status,
    403,
  );
}

async function assertSharedKeyIsolation({
  url,
  aPlanner,
  bPlanner,
  aCsv,
  bCsv,
  dbPath,
}) {
  const aCommit = await authPost(
    url,
    '/api/v1/imports',
    aPlanner,
    { csvText: aCsv },
    { 'Idempotency-Key': 'shared-key-1' },
  );
  const bCommit = await authPost(
    url,
    '/api/v1/imports',
    bPlanner,
    { csvText: bCsv },
    { 'Idempotency-Key': 'shared-key-1' },
  );
  assert.equal(aCommit.status, 201);
  assert.equal(bCommit.status, 201);
  assert.equal((await bCommit.json()).data.replayed, false);

  const aReplay = await authPost(
    url,
    '/api/v1/imports',
    aPlanner,
    { csvText: aCsv },
    { 'Idempotency-Key': 'shared-key-1' },
  );
  assert.equal(aReplay.status, 200);
  const aReplayBody = (await aReplay.json()).data;
  assert.equal(aReplayBody.replayed, true);
  assert.equal(aReplayBody.totalNetCents, -1525);
  assertDatabaseBatches(dbPath);
  await assertExportIsolation(url, aPlanner, bPlanner);
}

function assertDatabaseBatches(dbPath) {
  const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const batches = verifyDb
      .prepare(
        'SELECT household_id, total_net_cents FROM import_batches ORDER BY household_id',
      )
      .all();
    assert.deepEqual(
      batches.map((b) => [b.household_id, b.total_net_cents]),
      [
        ['household-a', -1525],
        ['household-b', -4250],
      ],
    );
  } finally {
    verifyDb.close();
  }
}

async function assertExportIsolation(url, aPlanner, bPlanner) {
  const aTx = (
    await (
      await authGet(url, '/api/v1/transactions?days=30&limit=500', aPlanner)
    ).json()
  ).data;
  const bTx = (
    await (
      await authGet(url, '/api/v1/transactions?days=30&limit=500', bPlanner)
    ).json()
  ).data;
  assert.equal(
    aTx.some((item) => item.description === 'Household B train'),
    false,
  );
  assert.equal(
    bTx.some((item) => item.description === 'Household A coffee'),
    false,
  );
}

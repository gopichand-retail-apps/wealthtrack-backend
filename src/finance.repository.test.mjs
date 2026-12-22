import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import * as repositoryModule from './finance.repository.mjs';
import { createFinanceRepository } from './finance.repository.mjs';
import { createImportService } from './import.service.mjs';
import { loadModel } from './server.mjs';

const fixtureDate = new Date('2026-10-31T12:00:00.000Z');
const householdA = 'household-a';

function createRepository(t) {
  const repository = createFinanceRepository({
    databasePath: ':memory:',
    model: loadModel(),
    now: fixtureDate,
    demoPassphrase: 'synthetic-repo-passphrase',
  });
  t.after(() => repository.close());
  return repository;
}

test('summary uses integer cents and produces one point per requested day', (t) => {
  const repository = createRepository(t);
  const summary = repository.getSummary(householdA, 30);

  assert.equal(summary.series.length, 30);
  assert.ok(Number.isInteger(summary.cashPositionCents));
  assert.ok(Number.isInteger(summary.incomeCents));
  assert.ok(Number.isInteger(summary.spendingCents));
  assert.ok(summary.accounts.length >= 2);
});

test('budget aggregates expenses by category without mutating transaction rows', (t) => {
  const repository = createRepository(t);
  const before = repository.getTransactions(householdA, {
    from: '2026-10-01T00:00:00.000Z',
    to: '2026-11-01T00:00:00.000Z',
    limit: 500,
  });
  const budgets = repository.getBudgets(householdA, fixtureDate);
  const groceries = budgets.find((budget) => budget.categoryId === 'groceries');

  assert.ok(groceries);
  assert.ok(groceries.spentCents > 0);
  assert.equal(
    repository.getTransactions(householdA, {
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-11-01T00:00:00.000Z',
      limit: 500,
    }).length,
    before.length,
  );
});

test('idempotent imports do not add duplicate rows', (t) => {
  const repository = createRepository(t);
  const rows = [
    {
      date: '2026-10-28',
      description: 'Imported market',
      category: 'groceries',
      accountId: 'checking',
      amountCents: -1234,
      currency: 'USD',
    },
  ];
  const first = repository.importTransactions(
    householdA,
    'wealthtrack-batch-1',
    rows,
  );
  const replay = repository.importTransactions(
    householdA,
    'wealthtrack-batch-1',
    rows,
  );

  assert.equal(first.rowsAdded, 1);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.equal(replay.rowsAdded, 1);
});

test('a reused key with another digest conflicts and writes nothing', (t) => {
  const repository = createRepository(t);
  const rows = [
    {
      date: '2026-10-28',
      description: 'Imported market',
      category: 'groceries',
      accountId: 'checking',
      amountCents: -1234,
      currency: 'USD',
    },
  ];
  const changedRows = [{ ...rows[0], amountCents: -999 }];

  const first = repository.importTransactions(
    householdA,
    'digest-batch',
    rows,
    'digest-a',
  );
  const same = repository.importTransactions(
    householdA,
    'digest-batch',
    rows,
    'digest-a',
  );
  const other = repository.importTransactions(
    householdA,
    'digest-batch',
    changedRows,
    'digest-b',
  );

  assert.equal(first.replayed, false);
  assert.equal(same.replayed, true);
  assert.equal(other.conflict, true);
  assert.equal(other.replayed, undefined);
  assert.equal(
    repository.getImportBatch(householdA, 'digest-batch').rowsAdded,
    1,
  );
  assert.equal(
    repository
      .getTransactions(householdA, {
        from: '2026-10-28T00:00:00.000Z',
        to: '2026-10-30T00:00:00.000Z',
        limit: 500,
      })
      .filter((transaction) => transaction.source === 'csv').length,
    1,
  );
});

test('adds the digest and household_id columns to a database created before they existed', () => {
  const database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE import_batches (
      idempotency_key TEXT PRIMARY KEY,
      imported_at TEXT NOT NULL,
      rows_added INTEGER NOT NULL,
      total_net_cents INTEGER NOT NULL
    )
  `);
  database
    .prepare('INSERT INTO import_batches VALUES (?, ?, ?, ?)')
    .run('legacy-batch', '2026-10-01T00:00:00.000Z', 2, 100);

  repositoryModule.upgradeSchema(database);
  repositoryModule.upgradeSchema(database);

  const columns = database
    .prepare('PRAGMA table_info(import_batches)')
    .all()
    .map((column) => column.name);
  const legacy = database.prepare('SELECT * FROM import_batches').get();
  database.close();
  assert.equal(columns.filter((name) => name === 'payload_digest').length, 1);
  assert.equal(columns.filter((name) => name === 'household_id').length, 1);
  assert.equal(legacy.payload_digest, null);
  assert.equal(legacy.household_id, householdA);
  assert.equal(legacy.rows_added, 2);
});

test('import transaction rolls back earlier rows after a constraint failure', (t) => {
  const repository = createRepository(t);
  const rows = [
    {
      date: '2026-10-28',
      description: 'Imported market',
      category: 'groceries',
      accountId: 'checking',
      amountCents: -1234,
      currency: 'USD',
    },
    {
      date: '2026-10-28',
      description: 'Invalid category',
      category: 'not-a-category',
      accountId: 'checking',
      amountCents: -100,
      currency: 'USD',
    },
  ];

  assert.throws(() =>
    repository.importTransactions(householdA, 'wealthtrack-rollback', rows),
  );
  assert.equal(
    repository.getImportBatch(householdA, 'wealthtrack-rollback'),
    null,
  );
  const transactions = repository.getTransactions(householdA, {
    from: '2026-10-28T00:00:00.000Z',
    to: '2026-10-30T00:00:00.000Z',
    limit: 500,
  });
  assert.equal(
    transactions.filter((transaction) => transaction.source === 'csv').length,
    0,
  );
});

function importExpenses(service, header) {
  let count = 0;
  function batch(n) {
    const csv = [
      header,
      ...Array.from(
        { length: n },
        () => '2025-03-10,Expense ' + ++count + ',groceries,checking,-1.00,USD',
      ),
    ].join('\n');
    assert.equal(service.preview(csv).validCount, n);
    assert.equal(service.commit(csv, 'batch-' + count).rowsAdded, n);
  }
  for (let i = 0; i < 12; i++) batch(400);
  batch(201);
}

test('summarizes the entire UTC interval independently of list limits', (t) => {
  const repo = createRepository(t);
  const service = createImportService({ repository: repo, model: loadModel() });
  const now = new Date('2025-03-10T16:00:00Z');
  const summary = () => repo.getSummary(householdA, 2, now);
  const initial = summary().cashPositionCents;
  const header = 'date,description,category,account,amount,currency';
  importExpenses(service, header);
  const result = summary();
  assert.equal(result.spendingCents, 500100);
  assert.equal(result.incomeCents, 0);
  assert.equal(result.netCashFlowCents, -500100);
  assert.equal(result.cashPositionCents, initial - 500100);
  assert.equal(result.savingsRatePct, 0);
  assert.deepEqual(result.categories, [
    { id: 'groceries', amountCents: 500100 },
  ]);
  assert.deepEqual(
    result.series.map((d) => d.amountCents),
    [0, -500100],
  );
  const filters = {
    from: '2025-03-09T00:00:00.000Z',
    to: '2025-03-11T00:00:00.000Z',
  };
  assert.equal(result.transactions.length, 6);
  assert.deepEqual(
    result.transactions,
    repo.getTransactions(householdA, { ...filters, limit: 6 }),
  );
  assert.equal(repo.getTransactions(householdA, filters).length, 100);
  assert.equal(repo.getSummary('household-b', 2, now).spendingCents, 0);
  const edges = [
    header,
    '2025-03-08,Before,income,checking,5.00,USD',
    '2025-03-09,Start,income,checking,10002.00,USD',
    '2025-03-11,After,income,checking,5.00,USD',
  ].join('\n');
  assert.equal(service.commit(edges, 'period-edges').rowsAdded, 3);
  assert.equal(summary().incomeCents, 1000200);
  assert.equal(summary().savingsRatePct, 50);
});

test('includes exactly 4999 and 5000 expenses', (t) => {
  const repo = createRepository(t);
  const service = createImportService({ repository: repo, model: loadModel() });
  for (let start = 0; start < 5000;) {
    const size = start === 4999 ? 1 : Math.min(400, 4999 - start);
    const csv = [
      'date,description,category,account,amount,currency',
      ...Array.from(
        { length: size },
        (_, i) =>
          '2025-02-02,Test ' + (start + i) + ',groceries,checking,-1.00,USD',
      ),
    ].join('\n');
    assert.equal(service.commit(csv, 'batch-' + start).rowsAdded, size);
    start += size;
    if (start >= 4999)
      assert.equal(
        repo.getSummary(householdA, 1, new Date('2025-02-02')).spendingCents,
        100 * start,
      );
  }
});

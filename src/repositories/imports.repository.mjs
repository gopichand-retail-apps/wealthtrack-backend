import { randomUUID } from 'node:crypto';
import { resolveReplay } from '../import.digest.mjs';
import { transaction } from './schema.mjs';

const maximumSafeCents = BigInt(Number.MAX_SAFE_INTEGER);

function absoluteCents(value) {
  const cents = BigInt(value);
  return cents < 0n ? -cents : cents;
}

function normalizeImportBatch(row) {
  return {
    ...row,
    rowsAdded: Number(row.rowsAdded),
    totalNetCents: Number(row.totalNetCents),
  };
}

export function getImportBatch(database, householdId, idempotencyKey) {
  const row = database
    .prepare(
      `
    SELECT idempotency_key AS idempotencyKey, imported_at AS importedAt,
      rows_added AS rowsAdded, total_net_cents AS totalNetCents,
      payload_digest AS payloadDigest
    FROM import_batches WHERE household_id = ? AND idempotency_key = ?
  `,
    )
    .get(householdId, idempotencyKey);
  return row ? normalizeImportBatch(row) : null;
}

export function canImportTransactions(database, householdId, rows) {
  const currentTransactions = database
    .prepare('SELECT amount_cents FROM transactions WHERE household_id = ?')
    .all(householdId);
  const openingBalances = database
    .prepare(
      'SELECT opening_balance_cents FROM accounts WHERE household_id = ?',
    )
    .all(householdId);
  const existingCents = currentTransactions.reduce(
    (total, row) => total + absoluteCents(row.amount_cents),
    0n,
  );
  const openingCents = openingBalances.reduce(
    (total, row) => total + absoluteCents(row.opening_balance_cents),
    0n,
  );
  const incomingCents = rows.reduce(
    (total, row) => total + absoluteCents(row.amountCents),
    0n,
  );
  return existingCents + openingCents + incomingCents <= maximumSafeCents;
}

function insertImportedTransactions(database, householdId, rows) {
  const insert = database.prepare(`
    INSERT INTO transactions
      (id, household_id, occurred_at, description, category_id, account_id, amount_cents, currency, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'csv')
  `);
  rows.forEach((row) => {
    insert.run(
      randomUUID(),
      householdId,
      new Date(`${row.date}T12:00:00.000Z`).toISOString(),
      row.description,
      row.category,
      row.accountId,
      row.amountCents,
      row.currency,
    );
  });
}

function insertImportBatch(database, batch) {
  database
    .prepare(
      `
    INSERT INTO import_batches
      (idempotency_key, household_id, imported_at, rows_added, total_net_cents, payload_digest)
    VALUES (?, ?, ?, ?, ?, ?)
  `,
    )
    .run(
      batch.key,
      batch.householdId,
      batch.importedAt,
      batch.rowsAdded,
      batch.totalNetCents,
      batch.digest,
    );
}

function insertActivityEvent(database, householdId, eventName, occurredAt) {
  database
    .prepare(
      `
    INSERT INTO activity_events (id, household_id, event_name, occurred_at) VALUES (?, ?, ?, ?)
  `,
    )
    .run(randomUUID(), householdId, eventName, occurredAt);
}

function commitImportBatch(
  database,
  householdId,
  idempotencyKey,
  rows,
  digest,
) {
  const importedAt = new Date().toISOString();
  const totalNetCents = rows.reduce((total, row) => total + row.amountCents, 0);
  insertImportedTransactions(database, householdId, rows);
  insertImportBatch(database, {
    key: idempotencyKey,
    householdId,
    importedAt,
    rowsAdded: rows.length,
    totalNetCents,
    digest,
  });
  insertActivityEvent(
    database,
    householdId,
    'transactions.imported',
    importedAt,
  );
  return {
    idempotencyKey,
    importedAt,
    rowsAdded: rows.length,
    totalNetCents,
    replayed: false,
  };
}

export function importTransactions(
  database,
  householdId,
  idempotencyKey,
  rows,
  digest = null,
) {
  return transaction(database, () => {
    const existing = getImportBatch(database, householdId, idempotencyKey);
    if (existing) return resolveReplay(existing, digest);
    if (!canImportTransactions(database, householdId, rows)) {
      return { rejected: true };
    }
    return commitImportBatch(
      database,
      householdId,
      idempotencyKey,
      rows,
      digest,
    );
  });
}

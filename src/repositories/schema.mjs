import { applyTableUpgrades, pendingTableUpgrades } from './migrations.mjs';
import { backupBeforeUpgrade } from './schema-backup.mjs';

export const DAY_MS = 24 * 60 * 60 * 1000;

export function transaction(database, work) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function dayStart(value) {
  const date = new Date(value);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

export function dateKey(value) {
  return new Date(value).toISOString().slice(0, 10);
}

function existingTablesSet(database) {
  return new Set(
    database
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name),
  );
}

function ensureTransactionIndexes(database, tables) {
  if (!tables.has('transactions')) return;
  database.exec(`
    CREATE INDEX IF NOT EXISTS transactions_date_idx ON transactions(occurred_at);
    CREATE INDEX IF NOT EXISTS transactions_category_date_idx ON transactions(category_id, occurred_at);
    CREATE INDEX IF NOT EXISTS transactions_account_date_idx ON transactions(account_id, occurred_at);
    CREATE INDEX IF NOT EXISTS transactions_household_date_idx ON transactions(household_id, occurred_at);
  `);
}

/**
 * Brings a database created by an earlier release up to the current household
 * schema. Existing rows are assigned to Household A with identical totals.
 */
export function upgradeSchema(database) {
  const fkEnabled =
    database.prepare('PRAGMA foreign_keys').get()?.foreign_keys === 1;
  database.exec('PRAGMA foreign_keys = OFF');
  try {
    transaction(database, () => {
      const tables = existingTablesSet(database);
      const pending = pendingTableUpgrades(database, tables);
      if (pending.length === 0) return;

      // The write lock keeps the backup and the rows being migrated in sync.
      backupBeforeUpgrade(database.location('main'));
      database.exec(
        'CREATE TABLE IF NOT EXISTS households (id TEXT PRIMARY KEY, name TEXT NOT NULL)',
      );
      database
        .prepare('INSERT OR IGNORE INTO households (id, name) VALUES (?, ?)')
        .run('household-a', 'Household A');
      applyTableUpgrades(database, pending);
      ensureTransactionIndexes(database, tables);

      const violation = database.prepare('PRAGMA foreign_key_check').get();
      if (violation) {
        throw new Error(
          `Foreign key check failed during schema upgrade in table ${violation.table}.`,
        );
      }
    });
  } finally {
    if (fkEnabled) database.exec('PRAGMA foreign_keys = ON');
  }
}

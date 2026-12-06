import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { getAccounts } from './repositories/accounts.repository.mjs';
import {
  canImportTransactions,
  getImportBatch,
  importTransactions,
} from './repositories/imports.repository.mjs';
import {
  getBills,
  getBudgets,
  getGoals,
} from './repositories/plans.repository.mjs';
import { upgradeSchema } from './repositories/schema.mjs';
import { seedDatabase } from './repositories/seed.mjs';
import {
  getSummary,
  getTransactions,
} from './repositories/transactions.repository.mjs';

const schemaUrl = new URL('./schema.sql', import.meta.url);

export { upgradeSchema };

export function createFinanceRepository({
  databasePath,
  model,
  now = new Date(),
}) {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(readFileSync(schemaUrl, 'utf8'));
    upgradeSchema(database);
    seedDatabase(database, model, now);
  } catch (error) {
    database.close();
    throw error;
  }
  return {
    close: () => database.close(),
    canImportTransactions: (rows) => canImportTransactions(database, rows),
    getAccounts: () => getAccounts(database),
    getBills: () => getBills(database),
    getBudgets: (date) => getBudgets(database, date),
    getGoals: () => getGoals(database),
    getImportBatch: (key) => getImportBatch(database, key),
    getSummary: (days, date) => getSummary(database, days, date),
    getTransactions: (filters) => getTransactions(database, filters),
    importTransactions: (key, rows, digest) =>
      importTransactions(database, key, rows, digest),
  };
}

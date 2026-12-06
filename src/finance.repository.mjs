import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  getAccountIds,
  getAccounts,
  hasAccount,
} from './repositories/accounts.repository.mjs';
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
import {
  getProfileForAuth,
  listProfiles,
} from './repositories/profiles.repository.mjs';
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
  demoPassphrase = process.env.WEALTHTRACK_DEMO_PASSPHRASE,
}) {
  const database = new DatabaseSync(databasePath);
  try {
    database.exec(readFileSync(schemaUrl, 'utf8'));
    upgradeSchema(database);
    seedDatabase(database, model, now, demoPassphrase);
  } catch (error) {
    database.close();
    throw error;
  }
  return {
    close: () => database.close(),
    listProfiles: () => listProfiles(database),
    getProfileForAuth: (profileId) => getProfileForAuth(database, profileId),
    canImportTransactions: (householdId, rows) =>
      canImportTransactions(database, householdId, rows),
    getAccounts: (householdId) => getAccounts(database, householdId),
    hasAccount: (householdId, accountId) =>
      hasAccount(database, householdId, accountId),
    getAccountIds: (householdId) => getAccountIds(database, householdId),
    getBills: (householdId) => getBills(database, householdId),
    getBudgets: (householdId, date) => getBudgets(database, householdId, date),
    getGoals: (householdId) => getGoals(database, householdId),
    getImportBatch: (householdId, key) =>
      getImportBatch(database, householdId, key),
    getSummary: (householdId, days, date) =>
      getSummary(database, householdId, days, date),
    getTransactions: (householdId, filters) =>
      getTransactions(database, householdId, filters),
    importTransactions: (householdId, key, rows, digest) =>
      importTransactions(database, householdId, key, rows, digest),
  };
}

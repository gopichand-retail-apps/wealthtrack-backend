import { hashPassphrase } from '../identity.mjs';
import { DAY_MS, dayStart, transaction } from './schema.mjs';

const HOUSEHOLD_A_ID = 'household-a';
const HOUSEHOLD_B_ID = 'household-b';

const demoProfiles = [
  {
    id: 'a-owner',
    householdId: HOUSEHOLD_A_ID,
    displayName: 'Taylor Morgan',
    role: 'owner',
  },
  {
    id: 'a-planner',
    householdId: HOUSEHOLD_A_ID,
    displayName: 'Jordan Rivera',
    role: 'planner',
  },
  {
    id: 'a-viewer',
    householdId: HOUSEHOLD_A_ID,
    displayName: 'Casey Patel',
    role: 'viewer',
  },
  {
    id: 'b-owner',
    householdId: HOUSEHOLD_B_ID,
    displayName: 'Morgan Lee',
    role: 'owner',
  },
  {
    id: 'b-planner',
    householdId: HOUSEHOLD_B_ID,
    displayName: 'Alex Chen',
    role: 'planner',
  },
  {
    id: 'b-viewer',
    householdId: HOUSEHOLD_B_ID,
    displayName: 'Samira Kim',
    role: 'viewer',
  },
];

const householdBSeed = {
  accounts: [
    {
      id: 'hb-checking',
      name: 'Joint checking',
      type: 'checking',
      currency: 'USD',
      openingBalanceCents: 410000,
    },
    {
      id: 'hb-savings',
      name: 'Family reserve',
      type: 'savings',
      currency: 'USD',
      openingBalanceCents: 920000,
    },
  ],
  transactions: [
    {
      id: 'hb-seed-income-1',
      daysAgo: 1,
      description: 'Consulting retainer',
      category: 'income',
      accountId: 'hb-checking',
      amountCents: 320000,
      currency: 'USD',
    },
    {
      id: 'hb-seed-housing-1',
      daysAgo: 2,
      description: 'Townhome mortgage',
      category: 'housing',
      accountId: 'hb-checking',
      amountCents: -175000,
      currency: 'USD',
    },
    {
      id: 'hb-seed-groceries-1',
      daysAgo: 3,
      description: 'Co-op market',
      category: 'groceries',
      accountId: 'hb-checking',
      amountCents: -14250,
      currency: 'USD',
    },
    {
      id: 'hb-seed-utilities-1',
      daysAgo: 5,
      description: 'Water and fiber',
      category: 'utilities',
      accountId: 'hb-checking',
      amountCents: -9800,
      currency: 'USD',
    },
  ],
  budgets: [
    {
      id: 'hb-budget-housing',
      categoryId: 'housing',
      limitCents: 180000,
      displayOrder: 1,
    },
    {
      id: 'hb-budget-groceries',
      categoryId: 'groceries',
      limitCents: 60000,
      displayOrder: 2,
    },
  ],
  goals: [
    {
      id: 'hb-goal-college',
      name: 'Education reserve',
      savedCents: 310000,
      targetCents: 750000,
      targetDate: '2028-05-01',
      displayOrder: 1,
    },
  ],
  bills: [
    {
      id: 'hb-bill-mortgage',
      name: 'Townhome mortgage',
      categoryId: 'housing',
      amountCents: 175000,
      accountId: 'hb-checking',
      cadence: 'monthly',
      dueInDays: 5,
      displayOrder: 1,
    },
  ],
};

function prepareSeedStatements(database) {
  return {
    household: database.prepare(
      'INSERT OR IGNORE INTO households (id, name) VALUES (?, ?)',
    ),
    profile: database.prepare(`
      INSERT OR IGNORE INTO profiles
        (id, household_id, display_name, role, passphrase_hash, scrypt_n, scrypt_r, scrypt_p)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    account: database.prepare(`
      INSERT OR IGNORE INTO accounts
        (id, household_id, name, type, currency, opening_balance_cents, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    category: database.prepare(
      'INSERT OR IGNORE INTO categories (id, household_id, kind, display_order) VALUES (?, ?, ?, ?)',
    ),
    transaction: database.prepare(`
      INSERT OR IGNORE INTO transactions
        (id, household_id, occurred_at, description, category_id, account_id, amount_cents, currency, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    budget: database.prepare(`
      INSERT OR IGNORE INTO budgets (id, household_id, category_id, limit_cents, display_order)
      VALUES (?, ?, ?, ?, ?)
    `),
    goal: database.prepare(`
      INSERT OR IGNORE INTO goals
        (id, household_id, name, saved_cents, target_cents, target_date, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `),
    bill: database.prepare(`
      INSERT OR IGNORE INTO recurring_bills
        (id, household_id, name, category_id, amount_cents, account_id, cadence, next_due, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
  };
}

function hasHouseholdData(database, householdId) {
  const account = database
    .prepare('SELECT 1 FROM accounts WHERE household_id = ? LIMIT 1')
    .get(householdId);
  const tx = database
    .prepare('SELECT 1 FROM transactions WHERE household_id = ? LIMIT 1')
    .get(householdId);
  return Boolean(account || tx);
}

function seedLedgerEntries(statements, householdId, categories, seed, today) {
  seed.accounts.forEach((account, index) => {
    statements.account.run(
      account.id,
      householdId,
      account.name,
      account.type,
      account.currency,
      account.openingBalanceCents,
      index + 1,
    );
  });
  categories.forEach((category, index) => {
    statements.category.run(category.id, householdId, category.kind, index + 1);
  });
  seed.transactions.forEach((item) => {
    const occurredAt = new Date(
      today.getTime() - item.daysAgo * DAY_MS,
    ).toISOString();
    statements.transaction.run(
      item.id,
      householdId,
      occurredAt,
      item.description,
      item.category,
      item.accountId,
      item.amountCents,
      item.currency,
      'seed',
    );
  });
}

function seedPlans(statements, householdId, seed, today) {
  seed.budgets.forEach((b) =>
    statements.budget.run(
      b.id,
      householdId,
      b.categoryId,
      b.limitCents,
      b.displayOrder,
    ),
  );
  seed.goals.forEach((g) =>
    statements.goal.run(
      g.id,
      householdId,
      g.name,
      g.savedCents,
      g.targetCents,
      g.targetDate,
      g.displayOrder,
    ),
  );
  seed.bills.forEach((b) => {
    const nextDue = new Date(
      today.getTime() + b.dueInDays * DAY_MS,
    ).toISOString();
    statements.bill.run(
      b.id,
      householdId,
      b.name,
      b.categoryId,
      b.amountCents,
      b.accountId,
      b.cadence,
      nextDue,
      b.displayOrder,
    );
  });
}

function seedHouseholdData(statements, householdId, categories, seed, today) {
  seedLedgerEntries(statements, householdId, categories, seed, today);
  seedPlans(statements, householdId, seed, today);
}

function seedProfiles(database, insertProfile, demoPassphrase) {
  const existing = new Set(
    database
      .prepare('SELECT id FROM profiles')
      .all()
      .map((row) => row.id),
  );
  for (const profile of demoProfiles) {
    if (existing.has(profile.id)) continue;
    const hashed = hashPassphrase(demoPassphrase);
    insertProfile.run(
      profile.id,
      profile.householdId,
      profile.displayName,
      profile.role,
      hashed.passphraseHash,
      hashed.scryptN,
      hashed.scryptR,
      hashed.scryptP,
    );
  }
}

export function seedDatabase(
  database,
  model,
  now,
  demoPassphrase = process.env.WEALTHTRACK_DEMO_PASSPHRASE,
) {
  const statements = prepareSeedStatements(database);
  const today = dayStart(now);
  transaction(database, () => {
    statements.household.run(HOUSEHOLD_A_ID, 'Household A');
    if (!hasHouseholdData(database, HOUSEHOLD_A_ID)) {
      seedHouseholdData(
        statements,
        HOUSEHOLD_A_ID,
        model.categories,
        model.seed,
        today,
      );
    }
    if (typeof demoPassphrase === 'string' && demoPassphrase.length > 0) {
      statements.household.run(HOUSEHOLD_B_ID, 'Household B');
      if (!hasHouseholdData(database, HOUSEHOLD_B_ID)) {
        seedHouseholdData(
          statements,
          HOUSEHOLD_B_ID,
          model.categories,
          householdBSeed,
          today,
        );
      }
      seedProfiles(database, statements.profile, demoPassphrase);
    }
  });
}

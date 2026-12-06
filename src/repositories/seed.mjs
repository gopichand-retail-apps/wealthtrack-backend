import { DAY_MS, dayStart, transaction } from './schema.mjs';

function prepareSeedStatements(database) {
  return {
    account: database.prepare(`
      INSERT OR IGNORE INTO accounts
        (id, name, type, currency, opening_balance_cents, display_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    category: database.prepare(
      'INSERT OR IGNORE INTO categories (id, kind, display_order) VALUES (?, ?, ?)',
    ),
    transaction: database.prepare(`
      INSERT OR IGNORE INTO transactions
        (id, occurred_at, description, category_id, account_id, amount_cents, currency, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    budget: database.prepare(`
      INSERT OR IGNORE INTO budgets (id, category_id, limit_cents, display_order)
      VALUES (?, ?, ?, ?)
    `),
    goal: database.prepare(`
      INSERT OR IGNORE INTO goals
        (id, name, saved_cents, target_cents, target_date, display_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `),
    bill: database.prepare(`
      INSERT OR IGNORE INTO recurring_bills
        (id, name, category_id, amount_cents, account_id, cadence, next_due, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
  };
}

function seedAccounts(insert, accounts) {
  accounts.forEach((account, index) => {
    insert.run(
      account.id,
      account.name,
      account.type,
      account.currency,
      account.openingBalanceCents,
      index + 1,
    );
  });
}

function seedCategories(insert, categories) {
  categories.forEach((category, index) => {
    insert.run(category.id, category.kind, index + 1);
  });
}

function seedTransactions(insert, transactions, today) {
  transactions.forEach((item) => {
    const occurredAt = new Date(
      today.getTime() - item.daysAgo * DAY_MS,
    ).toISOString();
    insert.run(
      item.id,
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

function seedBudgets(insert, budgets) {
  budgets.forEach((budget) => {
    insert.run(
      budget.id,
      budget.categoryId,
      budget.limitCents,
      budget.displayOrder,
    );
  });
}

function seedGoals(insert, goals) {
  goals.forEach((goal) => {
    insert.run(
      goal.id,
      goal.name,
      goal.savedCents,
      goal.targetCents,
      goal.targetDate,
      goal.displayOrder,
    );
  });
}

function seedBills(insert, bills, today) {
  bills.forEach((bill) => {
    const nextDue = new Date(
      today.getTime() + bill.dueInDays * DAY_MS,
    ).toISOString();
    insert.run(
      bill.id,
      bill.name,
      bill.categoryId,
      bill.amountCents,
      bill.accountId,
      bill.cadence,
      nextDue,
      bill.displayOrder,
    );
  });
}

export function seedDatabase(database, model, now) {
  const statements = prepareSeedStatements(database);
  const today = dayStart(now);
  transaction(database, () => {
    seedAccounts(statements.account, model.seed.accounts);
    seedCategories(statements.category, model.categories);
    seedTransactions(statements.transaction, model.seed.transactions, today);
    seedBudgets(statements.budget, model.seed.budgets);
    seedGoals(statements.goal, model.seed.goals);
    seedBills(statements.bill, model.seed.bills, today);
  });
}

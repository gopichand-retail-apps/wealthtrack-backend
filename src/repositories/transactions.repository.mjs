import { getAccounts } from './accounts.repository.mjs';
import { DAY_MS, dateKey, dayStart } from './schema.mjs';

function mapTransaction(row) {
  return {
    id: row.id,
    date: row.occurred_at,
    description: row.description,
    category: row.category_id,
    accountId: row.account_id,
    amountCents: Number(row.amount_cents),
    currency: row.currency,
    source: row.source,
  };
}

function sum(rows, predicate, project) {
  return rows.reduce(
    (total, row) => (predicate(row) ? total + project(row) : total),
    0,
  );
}

function buildTransactionFilters(
  householdId,
  { from, to, category, accountId, search },
) {
  const conditions = [
    'household_id = ?',
    'occurred_at >= ?',
    'occurred_at < ?',
  ];
  const values = [householdId, from, to];
  if (category) {
    conditions.push('category_id = ?');
    values.push(category);
  }
  if (accountId) {
    conditions.push('account_id = ?');
    values.push(accountId);
  }
  if (search) {
    conditions.push('instr(lower(description), lower(?)) > 0');
    values.push(search);
  }
  return { conditions, values };
}

export function getTransactions(
  database,
  householdId,
  { from, to, category, accountId, search, limit = 100 } = {},
) {
  const { conditions, values } = buildTransactionFilters(householdId, {
    from,
    to,
    category,
    accountId,
    search,
  });
  return database
    .prepare(
      `
    SELECT id, occurred_at, description, category_id, account_id, amount_cents, currency, source
    FROM transactions WHERE ${conditions.join(' AND ')}
    ORDER BY occurred_at DESC, id LIMIT ?
  `,
    )
    .all(...values, limit)
    .map(mapTransaction);
}

function calculateSavingsRate(netCashFlowCents, incomeCents) {
  return incomeCents > 0
    ? Math.round((netCashFlowCents / incomeCents) * 1000) / 10
    : 0;
}

function buildDailySeries(transactions, today, days) {
  const dailyTotals = new Map();
  for (const item of transactions) {
    const key = dateKey(item.date);
    dailyTotals.set(key, (dailyTotals.get(key) ?? 0) + item.amountCents);
  }
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(today.getTime() - (days - index - 1) * DAY_MS);
    const key = dateKey(day);
    return { date: key, amountCents: dailyTotals.get(key) ?? 0 };
  });
}

function buildCategorySpending(transactions) {
  const totals = new Map();
  for (const item of transactions) {
    if (item.amountCents >= 0) continue;
    totals.set(
      item.category,
      (totals.get(item.category) ?? 0) - item.amountCents,
    );
  }
  return [...totals.entries()].map(([id, amountCents]) => ({
    id,
    amountCents,
  }));
}

export function getSummary(database, householdId, days, now = new Date()) {
  const today = dayStart(now);
  const from = new Date(today.getTime() - (days - 1) * DAY_MS).toISOString();
  const to = new Date(today.getTime() + DAY_MS).toISOString();
  const transactions = getTransactions(database, householdId, {
    from,
    to,
    limit: 5000,
  });
  const incomeCents = sum(
    transactions,
    (item) => item.amountCents > 0,
    (item) => item.amountCents,
  );
  const spendingCents = sum(
    transactions,
    (item) => item.amountCents < 0,
    (item) => -item.amountCents,
  );
  const netCashFlowCents = incomeCents - spendingCents;
  const accounts = getAccounts(database, householdId);
  const cashPositionCents = accounts.reduce(
    (total, account) => total + account.balanceCents,
    0,
  );
  return {
    periodDays: days,
    cashPositionCents,
    incomeCents,
    spendingCents,
    netCashFlowCents,
    savingsRatePct: calculateSavingsRate(netCashFlowCents, incomeCents),
    accounts,
    series: buildDailySeries(transactions, today, days),
    categories: buildCategorySpending(transactions),
    transactions: transactions.slice(0, 6),
  };
}

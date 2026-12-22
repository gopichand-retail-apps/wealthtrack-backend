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

function buildDailySeries(dailyTotals, today, days) {
  return Array.from({ length: days }, (_, index) => {
    const day = new Date(today.getTime() - (days - index - 1) * DAY_MS);
    const key = dateKey(day);
    return { date: key, amountCents: dailyTotals.get(key) ?? 0 };
  });
}

function summaryRows(database, householdId, from, to) {
  // Stream in list order so category ordering and the recent six remain stable.
  return database
    .prepare(
      `
    SELECT id, occurred_at, description, category_id, account_id, amount_cents, currency, source
    FROM transactions WHERE household_id = ? AND occurred_at >= ? AND occurred_at < ?
    ORDER BY occurred_at DESC, id
  `,
    )
    .iterate(householdId, from, to);
}

export function getSummary(database, householdId, days, now = new Date()) {
  const today = dayStart(now);
  const from = new Date(today.getTime() - (days - 1) * DAY_MS).toISOString();
  const to = new Date(today.getTime() + DAY_MS).toISOString();
  const transactions = [];
  const dailyTotals = new Map();
  const spending = new Map();
  let incomeCents = 0;
  let spendingCents = 0;
  for (const row of summaryRows(database, householdId, from, to)) {
    if (transactions.length < 6) transactions.push(mapTransaction(row));
    const cents = Number(row.amount_cents);
    const day = dateKey(row.occurred_at);
    dailyTotals.set(day, (dailyTotals.get(day) ?? 0) + cents);
    if (cents < 0) {
      spendingCents -= cents;
      spending.set(
        row.category_id,
        (spending.get(row.category_id) ?? 0) - cents,
      );
    } else incomeCents += cents;
  }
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
    series: buildDailySeries(dailyTotals, today, days),
    categories: Array.from(spending, ([id, amountCents]) => ({
      id,
      amountCents,
    })),
    transactions,
  };
}

function budgetResult(row, spentByCategory) {
  const limitCents = Number(row.limitCents);
  const spentCents = spentByCategory.get(row.categoryId) ?? 0;
  return {
    id: row.id,
    categoryId: row.categoryId,
    limitCents,
    spentCents,
    remainingCents: limitCents - spentCents,
  };
}

export function getBudgets(database, now = new Date()) {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
  ).toISOString();
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1),
  ).toISOString();
  const spending = database
    .prepare(
      `
    SELECT category_id AS categoryId, COALESCE(-SUM(amount_cents), 0) AS spentCents
    FROM transactions WHERE occurred_at >= ? AND occurred_at < ? AND amount_cents < 0
    GROUP BY category_id
  `,
    )
    .all(start, end);
  const spentByCategory = new Map(
    spending.map((row) => [row.categoryId, Number(row.spentCents)]),
  );
  return database
    .prepare(
      `
    SELECT id, category_id AS categoryId, limit_cents AS limitCents
    FROM budgets ORDER BY display_order
  `,
    )
    .all()
    .map((row) => budgetResult(row, spentByCategory));
}

export function getGoals(database) {
  return database
    .prepare(
      `
    SELECT id, name, saved_cents AS savedCents, target_cents AS targetCents,
      target_date AS targetDate FROM goals ORDER BY display_order
  `,
    )
    .all()
    .map((row) => ({
      ...row,
      savedCents: Number(row.savedCents),
      targetCents: Number(row.targetCents),
    }));
}

export function getBills(database) {
  return database
    .prepare(
      `
    SELECT id, name, category_id AS categoryId, amount_cents AS amountCents,
      account_id AS accountId, cadence, next_due AS nextDue
    FROM recurring_bills ORDER BY next_due, display_order
  `,
    )
    .all()
    .map((row) => ({ ...row, amountCents: Number(row.amountCents) }));
}

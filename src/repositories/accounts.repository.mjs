export function getAccounts(database, householdId) {
  const rows = database
    .prepare(
      `
    SELECT a.id, a.name, a.type, a.currency, a.opening_balance_cents AS openingBalanceCents,
      a.display_order AS displayOrder, COALESCE(SUM(t.amount_cents), 0) AS activityCents
    FROM accounts a
    LEFT JOIN transactions t ON t.account_id = a.id AND t.household_id = a.household_id
    WHERE a.household_id = ?
    GROUP BY a.id ORDER BY a.display_order
  `,
    )
    .all(householdId);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    currency: row.currency,
    openingBalanceCents: Number(row.openingBalanceCents),
    balanceCents: Number(row.openingBalanceCents) + Number(row.activityCents),
  }));
}

export function hasAccount(database, householdId, accountId) {
  return Boolean(
    database
      .prepare(
        'SELECT 1 FROM accounts WHERE household_id = ? AND id = ? LIMIT 1',
      )
      .get(householdId, accountId),
  );
}

export function getAccountIds(database, householdId) {
  return new Set(
    database
      .prepare('SELECT id FROM accounts WHERE household_id = ?')
      .all(householdId)
      .map((row) => row.id),
  );
}

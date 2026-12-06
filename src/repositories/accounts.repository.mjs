export function getAccounts(database) {
  const rows = database
    .prepare(
      `
    SELECT a.id, a.name, a.type, a.currency, a.opening_balance_cents AS openingBalanceCents,
      a.display_order AS displayOrder, COALESCE(SUM(t.amount_cents), 0) AS activityCents
    FROM accounts a LEFT JOIN transactions t ON t.account_id = a.id
    GROUP BY a.id ORDER BY a.display_order
  `,
    )
    .all();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    currency: row.currency,
    openingBalanceCents: Number(row.openingBalanceCents),
    balanceCents: Number(row.openingBalanceCents) + Number(row.activityCents),
  }));
}

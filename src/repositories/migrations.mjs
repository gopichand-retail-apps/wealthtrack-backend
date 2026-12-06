const tableSpecs = [
  {
    name: 'accounts',
    createSql: (name) => `
      CREATE TABLE ${name} (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES households(id),
        name TEXT NOT NULL, type TEXT NOT NULL, currency TEXT NOT NULL,
        opening_balance_cents INTEGER NOT NULL, display_order INTEGER NOT NULL,
        UNIQUE (household_id, id)
      )`,
    selectSql: () =>
      "SELECT id, 'household-a', name, type, currency, opening_balance_cents, display_order FROM accounts",
  },
  {
    name: 'categories',
    createSql: (name) => `
      CREATE TABLE ${name} (
        id TEXT NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        kind TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
        display_order INTEGER NOT NULL,
        PRIMARY KEY (household_id, id)
      )`,
    selectSql: () =>
      "SELECT id, 'household-a', kind, display_order FROM categories",
  },
  {
    name: 'transactions',
    createSql: (name) => `
      CREATE TABLE ${name} (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES households(id),
        occurred_at TEXT NOT NULL, description TEXT NOT NULL,
        category_id TEXT NOT NULL, account_id TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents != 0),
        currency TEXT NOT NULL, source TEXT NOT NULL,
        FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id),
        FOREIGN KEY (household_id, account_id) REFERENCES accounts(household_id, id)
      )`,
    selectSql: () =>
      [
        "SELECT id, 'household-a', occurred_at, description,",
        'category_id, account_id, amount_cents, currency, source',
        'FROM transactions',
      ].join(' '),
  },
  {
    name: 'budgets',
    createSql: (name) => `
      CREATE TABLE ${name} (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES households(id),
        category_id TEXT NOT NULL,
        limit_cents INTEGER NOT NULL CHECK (limit_cents >= 0),
        display_order INTEGER NOT NULL,
        FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id)
      )`,
    selectSql: () =>
      "SELECT id, 'household-a', category_id, limit_cents, display_order FROM budgets",
  },
  {
    name: 'goals',
    createSql: (name) => `
      CREATE TABLE ${name} (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES households(id),
        name TEXT NOT NULL, saved_cents INTEGER NOT NULL CHECK (saved_cents >= 0),
        target_cents INTEGER NOT NULL CHECK (target_cents > 0),
        target_date TEXT NOT NULL, display_order INTEGER NOT NULL
      )`,
    selectSql: () =>
      "SELECT id, 'household-a', name, saved_cents, target_cents, target_date, display_order FROM goals",
  },
  {
    name: 'recurring_bills',
    createSql: (name) => `
      CREATE TABLE ${name} (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES households(id),
        name TEXT NOT NULL, category_id TEXT NOT NULL,
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        account_id TEXT NOT NULL, cadence TEXT NOT NULL,
        next_due TEXT NOT NULL, display_order INTEGER NOT NULL,
        FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id),
        FOREIGN KEY (household_id, account_id) REFERENCES accounts(household_id, id)
      )`,
    selectSql: () =>
      [
        "SELECT id, 'household-a', name, category_id, amount_cents,",
        'account_id, cadence, next_due, display_order FROM recurring_bills',
      ].join(' '),
  },
  {
    name: 'import_batches',
    createSql: (name) => `
      CREATE TABLE ${name} (
        idempotency_key TEXT NOT NULL,
        household_id TEXT NOT NULL REFERENCES households(id),
        imported_at TEXT NOT NULL, rows_added INTEGER NOT NULL,
        total_net_cents INTEGER NOT NULL, payload_digest TEXT,
        PRIMARY KEY (household_id, idempotency_key)
      )`,
    selectSql: (columns) => {
      const digestColumn = columns.has('payload_digest')
        ? 'payload_digest'
        : 'NULL';
      return [
        "SELECT idempotency_key, 'household-a', imported_at,",
        `rows_added, total_net_cents, ${digestColumn} FROM import_batches`,
      ].join(' ');
    },
  },
  {
    name: 'activity_events',
    createSql: (name) => `
      CREATE TABLE ${name} (
        id TEXT PRIMARY KEY,
        household_id TEXT NOT NULL REFERENCES households(id),
        event_name TEXT NOT NULL, occurred_at TEXT NOT NULL
      )`,
    selectSql: () =>
      "SELECT id, 'household-a', event_name, occurred_at FROM activity_events",
  },
];

function getTableColumns(database, tableName) {
  return new Set(
    database
      .prepare(`PRAGMA table_info(${tableName})`)
      .all()
      .map((column) => column.name),
  );
}

function rebuildTable(database, spec, columns) {
  const tempName = `${spec.name}_wt01`;
  database.exec(`DROP TABLE IF EXISTS ${tempName}`);
  database.exec(spec.createSql(tempName));
  database.exec(`INSERT INTO ${tempName} ${spec.selectSql(columns)}`);
  database.exec(`DROP TABLE ${spec.name}`);
  database.exec(`ALTER TABLE ${tempName} RENAME TO ${spec.name}`);
}

export function pendingTableUpgrades(database, existingTables) {
  const pending = [];
  for (const spec of tableSpecs) {
    if (!existingTables.has(spec.name)) continue;
    const columns = getTableColumns(database, spec.name);
    const missingDigest =
      spec.name === 'import_batches' && !columns.has('payload_digest');
    if (!columns.has('household_id') || missingDigest) {
      pending.push({ spec, columns });
    }
  }
  return pending;
}

export function applyTableUpgrades(database, pending) {
  for (const { spec, columns } of pending) {
    rebuildTable(database, spec, columns);
  }
}

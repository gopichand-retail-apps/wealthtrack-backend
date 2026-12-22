PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'planner', 'viewer')),
  passphrase_hash TEXT NOT NULL,
  scrypt_n INTEGER NOT NULL CHECK (scrypt_n >= 16384),
  scrypt_r INTEGER NOT NULL CHECK (scrypt_r >= 1),
  scrypt_p INTEGER NOT NULL CHECK (scrypt_p >= 1)
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  currency TEXT NOT NULL,
  opening_balance_cents INTEGER NOT NULL,
  display_order INTEGER NOT NULL,
  UNIQUE (household_id, id)
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT NOT NULL,
  household_id TEXT NOT NULL REFERENCES households(id),
  kind TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'transfer')),
  display_order INTEGER NOT NULL,
  PRIMARY KEY (household_id, id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  occurred_at TEXT NOT NULL,
  description TEXT NOT NULL,
  category_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents != 0),
  currency TEXT NOT NULL,
  source TEXT NOT NULL,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id),
  FOREIGN KEY (household_id, account_id) REFERENCES accounts(household_id, id)
);

CREATE INDEX IF NOT EXISTS transactions_date_idx ON transactions(occurred_at);
CREATE INDEX IF NOT EXISTS transactions_category_date_idx ON transactions(category_id, occurred_at);
CREATE INDEX IF NOT EXISTS transactions_account_date_idx ON transactions(account_id, occurred_at);
CREATE INDEX IF NOT EXISTS transactions_household_date_idx ON transactions(household_id, occurred_at);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  category_id TEXT NOT NULL,
  limit_cents INTEGER NOT NULL CHECK (limit_cents >= 0),
  display_order INTEGER NOT NULL,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id)
);

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  saved_cents INTEGER NOT NULL CHECK (saved_cents >= 0),
  target_cents INTEGER NOT NULL CHECK (target_cents > 0),
  target_date TEXT NOT NULL,
  display_order INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS recurring_bills (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  name TEXT NOT NULL,
  category_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  account_id TEXT NOT NULL,
  cadence TEXT NOT NULL,
  next_due TEXT NOT NULL,
  display_order INTEGER NOT NULL,
  FOREIGN KEY (household_id, category_id) REFERENCES categories(household_id, id),
  FOREIGN KEY (household_id, account_id) REFERENCES accounts(household_id, id)
);

CREATE TABLE IF NOT EXISTS import_batches (
  idempotency_key TEXT NOT NULL,
  household_id TEXT NOT NULL REFERENCES households(id),
  imported_at TEXT NOT NULL,
  rows_added INTEGER NOT NULL,
  total_net_cents INTEGER NOT NULL,
  payload_digest TEXT,
  PRIMARY KEY (household_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS activity_events (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL REFERENCES households(id),
  event_name TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);

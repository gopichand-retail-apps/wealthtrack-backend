export const DAY_MS = 24 * 60 * 60 * 1000;

export function transaction(database, work) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function dayStart(value) {
  const date = new Date(value);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

export function dateKey(value) {
  return new Date(value).toISOString().slice(0, 10);
}

/**
 * Brings a database created by an earlier release up to the current schema.
 * `schema.sql` only creates missing tables, so a column added later needs an
 * explicit, additive step. The step is safe to repeat.
 */
export function upgradeSchema(database) {
  const hasDigestColumn = database
    .prepare('PRAGMA table_info(import_batches)')
    .all()
    .some((column) => column.name === 'payload_digest');
  if (!hasDigestColumn) {
    database.exec('ALTER TABLE import_batches ADD COLUMN payload_digest TEXT');
  }
}

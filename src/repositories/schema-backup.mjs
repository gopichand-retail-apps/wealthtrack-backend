import { existsSync, mkdtempDisposableSync, renameSync } from 'node:fs';
import { join, parse } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { writeLog } from '../observability/logging.mjs';

export function backupBeforeUpgrade(databasePath) {
  if (databasePath === null) return;

  const { dir, name } = parse(databasePath);
  const timestamp = new Date().toISOString().replaceAll(':', '-');
  const fileName = `${name}.pre-wt01-${timestamp}.sqlite`;
  const backupPath = join(dir, fileName);

  try {
    using staging = mkdtempDisposableSync(join(dir, '.wealthtrack-backup-'));
    const stagedPath = join(staging.path, 'snapshot.sqlite');
    // VACUUM cannot run on the connection that holds the write transaction.
    using source = new DatabaseSync(databasePath, { readOnly: true });
    source.prepare('VACUUM main INTO ?').run(stagedPath);
    {
      using snapshot = new DatabaseSync(stagedPath, { readOnly: true });
      if (
        snapshot.prepare('PRAGMA integrity_check').get().integrity_check !==
        'ok'
      ) {
        throw new Error('The SQLite backup failed its integrity check.');
      }
    }
    if (existsSync(backupPath))
      throw new Error('The SQLite backup already exists.');
    renameSync(stagedPath, backupPath);
  } catch {
    throw new Error(`Could not create verified SQLite backup ${fileName}.`);
  }

  writeLog({ eventName: 'sqlite.upgrade.backup', fileName });
}

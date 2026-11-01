import Database from 'better-sqlite3';

export type Db = Database.Database;

/**
 * The only place PRAGMAs live. `secure_delete=ON` zeroes deleted bytes (hard delete is real);
 * the journal stays in the default rollback mode (not WAL) so no `-wal` file keeps old pages.
 */
export function openDatabase(path: string): Db {
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  db.pragma('secure_delete = ON');
  db.pragma('journal_mode = DELETE');
  return db;
}

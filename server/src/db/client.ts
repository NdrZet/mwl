import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

export type SqliteDb = Database.Database;

export function openDatabase(dbPath: string, debugSql = false): SqliteDb {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const options: Database.Options = debugSql ? { verbose: console.log } : {};
  const db = new Database(dbPath, options);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}

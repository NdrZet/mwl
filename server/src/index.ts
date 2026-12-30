import 'dotenv/config';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { loadConfig } from './config';
import { openDatabase } from './db/client';
import { runMigrations } from './db/migrations';
import { createApp } from './app';

const config = loadConfig();
const db = openDatabase(config.dbPath, config.debugSql);
runMigrations(db);

if (config.musicRoot) {
  const existing = db.prepare('SELECT id FROM library_roots WHERE path = ?').get(config.musicRoot);
  if (!existing) {
    db.prepare('INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)')
      .run(randomUUID(), 'Primary', config.musicRoot, new Date().toISOString());
  }
}

if (config.importRoot && config.importRoot !== config.musicRoot) {
  try {
    fs.mkdirSync(config.importRoot, { recursive: true });
  } catch (err) {
    console.warn(`Could not create IMPORT_ROOT directory (${config.importRoot}):`, (err as Error).message);
  }
  const existingImport = db.prepare('SELECT id FROM library_roots WHERE path = ?').get(config.importRoot);
  if (!existingImport) {
    db.prepare('INSERT INTO library_roots (id, label, path, is_enabled, created_at) VALUES (?, ?, ?, 1, ?)')
      .run(randomUUID(), 'Imports', config.importRoot, new Date().toISOString());
  }
}

const { app } = createApp(config, db);

const server = app.listen(config.port, config.host, () => {
  console.log(`MWL API v2 listening on http://${config.host}:${config.port}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

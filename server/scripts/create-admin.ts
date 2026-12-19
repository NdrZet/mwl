import 'dotenv/config';
import { loadConfig } from '../src/config';
import { openDatabase } from '../src/db/client';
import { runMigrations } from '../src/db/migrations';
import { hashPassword } from '../src/modules/auth/router';
import { generateId } from '../src/utils/crypto';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const username = getArg('--username');
  const password = getArg('--password');
  const email = getArg('--email') ?? null;

  if (!username || username.length < 3) {
    console.error('Usage: node dist-v2/scripts/create-admin.js --username <name> --password <pass> [--email <email>]');
    process.exit(1);
  }
  if (!password || password.length < 8) {
    console.error('Error: --password must be at least 8 characters');
    process.exit(1);
  }

  const config = loadConfig();
  const db = openDatabase(config.dbPath, config.debugSql);
  runMigrations(db);

  try {
    const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
    if (existing) {
      console.error(`User "${username}" already exists.`);
      process.exit(1);
    }

    const passwordHash = await hashPassword(password);
    const id = generateId();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO users (id, username, email, password_hash, role, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)
    `).run(id, username, email, passwordHash, now, now);

    console.log(`Created admin user "${username}" (id=${id}).`);
  } finally {
    db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

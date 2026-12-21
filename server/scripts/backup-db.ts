import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';

export interface BackupOptions {
  dbPath: string;
  backupDir: string;
  keep: number;
}

export interface BackupResult {
  filePath: string;
  sizeBytes: number;
  prunedFiles: string[];
}

function formatTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate()),
    '-',
    pad(date.getUTCHours()),
    pad(date.getUTCMinutes()),
    pad(date.getUTCSeconds()),
  ].join('');
}

export async function runBackup(options: BackupOptions): Promise<BackupResult> {
  const dbPath = path.resolve(options.dbPath);
  const backupDir = path.resolve(options.backupDir);
  const keep = Math.max(1, Math.floor(options.keep));

  if (!fs.existsSync(dbPath)) {
    throw new Error(`Database file not found: ${dbPath}`);
  }

  fs.mkdirSync(backupDir, { recursive: true });
  const fileName = `mwl-${formatTimestamp(new Date())}.sqlite`;
  const tmpPath = path.join(backupDir, `.${fileName}.tmp`);
  const finalPath = path.join(backupDir, fileName);

  const src = new Database(dbPath, { readonly: true, fileMustExist: true });
  src.pragma('busy_timeout = 5000');
  try {
    await src.backup(tmpPath);
  } finally {
    src.close();
  }

  // Verify backup integrity before promoting the temporary file.
  const checkDb = new Database(tmpPath, { readonly: true, fileMustExist: true });
  try {
    const result = checkDb.pragma('quick_check', { simple: true });
    if (result !== 'ok') {
      fs.rmSync(tmpPath, { force: true });
      throw new Error(`Backup integrity check failed: ${String(result)}`);
    }
  } finally {
    checkDb.close();
  }

  fs.renameSync(tmpPath, finalPath);
  const sizeBytes = fs.statSync(finalPath).size;

  const existing = fs
    .readdirSync(backupDir)
    .filter((name) => /^mwl-\d{8}-\d{6}\.sqlite$/.test(name))
    .sort()
    .reverse();

  const prunedFiles: string[] = [];
  for (const oldName of existing.slice(keep)) {
    const full = path.join(backupDir, oldName);
    fs.rmSync(full, { force: true });
    prunedFiles.push(oldName);
  }

  return { filePath: finalPath, sizeBytes, prunedFiles };
}

async function main() {
  const dbPath = process.env.DB_PATH || './data/mwl.sqlite';
  const backupDir = process.env.BACKUP_DIR || path.join(path.dirname(dbPath), 'backups');
  const keep = Number(process.env.BACKUP_KEEP || '14');
  const result = await runBackup({ dbPath, backupDir, keep });
  console.log(
    `Backup created: ${result.filePath} (${result.sizeBytes} bytes, pruned ${result.prunedFiles.length} old backup(s))`
  );
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Backup failed:', err);
    process.exit(1);
  });
}

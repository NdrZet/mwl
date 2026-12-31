import { z } from 'zod';
import { AppConfig } from '../config';
import { SqliteDb } from '../db/client';

export interface ServerSettings {
  discoverEnabled: boolean;
  discoverDefaultProvider: 'deezer' | 'itunes';
  importRootId: string | null;
  allowPreviewImport: boolean;
  ytDlpPath: string | null;
  maxCoverCacheMb: number;
  scanConcurrency: number;
  lyricsAutoFetch: boolean;
  maxUploadMb: number;
  flacOnlySearch: boolean;
  autoPersistStreams: boolean;
  losslessProvider: 'none' | 'slskd';
  slskdUrl: string | null;
  slskdDownloadDir: string | null;
}

export const serverSettingsPatchSchema = z.object({
  discoverEnabled: z.boolean().optional(),
  discoverDefaultProvider: z.enum(['deezer', 'itunes']).optional(),
  importRootId: z.string().min(1).nullable().optional(),
  allowPreviewImport: z.boolean().optional(),
  ytDlpPath: z
    .string()
    .trim()
    .max(512)
    .refine((v) => !v.includes('\0') && !/[;&|`$<>]/.test(v), 'Invalid yt-dlp path')
    .nullable()
    .optional(),
  maxCoverCacheMb: z.coerce.number().int().min(50).max(50000).optional(),
  scanConcurrency: z.coerce.number().int().min(1).max(8).optional(),
  lyricsAutoFetch: z.boolean().optional(),
  maxUploadMb: z.coerce.number().int().min(10).max(2048).optional(),
  flacOnlySearch: z.boolean().optional(),
  autoPersistStreams: z.boolean().optional(),
  losslessProvider: z.enum(['none', 'slskd']).optional(),
  slskdUrl: z
    .string()
    .trim()
    .max(512)
    .refine((v) => {
      if (!v) return true;
      try {
        const parsed = new URL(v);
        return (
          (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
          !parsed.username &&
          !parsed.password
        );
      } catch {
        return false;
      }
    }, 'Invalid slskd URL (expected http:// or https:// without credentials)')
    .nullable()
    .optional(),
  slskdDownloadDir: z
    .string()
    .trim()
    .max(512)
    .refine((v) => !v.includes('\0') && !/[;&|`$<>]/.test(v), 'Invalid slskd download directory')
    .nullable()
    .optional(),
});

export function defaultServerSettings(config: AppConfig): ServerSettings {
  const slskdConfigured = Boolean(config.slskdUrl && config.slskdApiKey);
  return {
    discoverEnabled: config.discoverEnabled,
    discoverDefaultProvider: 'deezer',
    importRootId: null,
    allowPreviewImport: false,
    ytDlpPath: config.ytDlpPath,
    maxCoverCacheMb: 500,
    scanConcurrency: 2,
    lyricsAutoFetch: true,
    maxUploadMb: 250,
    flacOnlySearch: config.flacOnlySearch,
    autoPersistStreams: config.autoPersistStreams,
    losslessProvider: slskdConfigured ? 'slskd' : 'none',
    slskdUrl: config.slskdUrl,
    slskdDownloadDir: config.slskdDownloadDir,
  };
}

export function getServerSettings(db: SqliteDb, config: AppConfig): ServerSettings {
  const defaults = defaultServerSettings(config);
  const rows = db
    .prepare('SELECT key, value FROM server_settings')
    .all() as Array<{ key: string; value: string }>;

  const map = new Map<string, unknown>();
  for (const row of rows) {
    try {
      map.set(row.key, JSON.parse(row.value));
    } catch {
      map.set(row.key, row.value);
    }
  }

  return {
    discoverEnabled:
      typeof map.get('discoverEnabled') === 'boolean'
        ? (map.get('discoverEnabled') as boolean)
        : defaults.discoverEnabled,
    discoverDefaultProvider:
      map.get('discoverDefaultProvider') === 'itunes' ? 'itunes' : defaults.discoverDefaultProvider,
    importRootId:
      map.get('importRootId') === null || typeof map.get('importRootId') === 'string'
        ? (map.get('importRootId') as string | null)
        : defaults.importRootId,
    allowPreviewImport:
      typeof map.get('allowPreviewImport') === 'boolean'
        ? (map.get('allowPreviewImport') as boolean)
        : defaults.allowPreviewImport,
    ytDlpPath:
      map.get('ytDlpPath') === null || typeof map.get('ytDlpPath') === 'string'
        ? ((map.get('ytDlpPath') as string | null) || defaults.ytDlpPath)
        : defaults.ytDlpPath,
    maxCoverCacheMb:
      typeof map.get('maxCoverCacheMb') === 'number' && Number.isFinite(map.get('maxCoverCacheMb'))
        ? (map.get('maxCoverCacheMb') as number)
        : defaults.maxCoverCacheMb,
    scanConcurrency:
      typeof map.get('scanConcurrency') === 'number' && Number.isFinite(map.get('scanConcurrency'))
        ? (map.get('scanConcurrency') as number)
        : defaults.scanConcurrency,
    lyricsAutoFetch:
      typeof map.get('lyricsAutoFetch') === 'boolean'
        ? (map.get('lyricsAutoFetch') as boolean)
        : defaults.lyricsAutoFetch,
    maxUploadMb:
      typeof map.get('maxUploadMb') === 'number' && Number.isFinite(map.get('maxUploadMb'))
        ? (map.get('maxUploadMb') as number)
        : defaults.maxUploadMb,
    flacOnlySearch:
      typeof map.get('flacOnlySearch') === 'boolean'
        ? (map.get('flacOnlySearch') as boolean)
        : defaults.flacOnlySearch,
    autoPersistStreams:
      typeof map.get('autoPersistStreams') === 'boolean'
        ? (map.get('autoPersistStreams') as boolean)
        : defaults.autoPersistStreams,
    losslessProvider:
      map.get('losslessProvider') === 'slskd' || map.get('losslessProvider') === 'none'
        ? (map.get('losslessProvider') as 'none' | 'slskd')
        : defaults.losslessProvider,
    slskdUrl:
      map.get('slskdUrl') === null || typeof map.get('slskdUrl') === 'string'
        ? ((map.get('slskdUrl') as string | null) || defaults.slskdUrl)
        : defaults.slskdUrl,
    slskdDownloadDir:
      map.get('slskdDownloadDir') === null || typeof map.get('slskdDownloadDir') === 'string'
        ? ((map.get('slskdDownloadDir') as string | null) || defaults.slskdDownloadDir)
        : defaults.slskdDownloadDir,
  };
}

export function updateServerSettings(
  db: SqliteDb,
  config: AppConfig,
  patch: z.infer<typeof serverSettingsPatchSchema>
): ServerSettings {
  const now = new Date().toISOString();
  const upsert = db.prepare(`
    INSERT INTO server_settings (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);

  const tx = db.transaction(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      upsert.run(key, JSON.stringify(value), now);
    }
  });
  tx();

  return getServerSettings(db, config);
}

export function resolveImportRoot(
  db: SqliteDb,
  config: AppConfig
): { id: string; label: string; path: string } | null {
  const settings = getServerSettings(db, config);
  if (settings.importRootId) {
    const row = db
      .prepare('SELECT id, label, path FROM library_roots WHERE id = ? AND is_enabled = 1')
      .get(settings.importRootId) as { id: string; label: string; path: string } | undefined;
    if (row) return row;
  }
  if (config.importRoot) {
    const configured = db
      .prepare('SELECT id, label, path FROM library_roots WHERE path = ? AND is_enabled = 1')
      .get(config.importRoot) as { id: string; label: string; path: string } | undefined;
    if (configured) return configured;
  }
  const fallback = db
    .prepare('SELECT id, label, path FROM library_roots WHERE is_enabled = 1 ORDER BY created_at ASC LIMIT 1')
    .get() as { id: string; label: string; path: string } | undefined;
  return fallback ?? null;
}

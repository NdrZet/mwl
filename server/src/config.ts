import path from 'path';
import { z } from 'zod';

function clampedIntEnv(defaultValue: number, min: number, max: number) {
  return z
    .union([z.string(), z.number(), z.undefined()])
    .optional()
    .transform((raw, ctx) => {
      if (raw === undefined) return defaultValue;
      const str = typeof raw === 'string' ? raw.trim() : String(raw);
      if (str === '') return defaultValue;
      const parsed = Number(str);
      if (!Number.isFinite(parsed)) {
        ctx.addIssue({ code: 'custom', message: `Expected a finite number, got "${str}"` });
        return z.NEVER;
      }
      return Math.max(min, Math.min(max, Math.trunc(parsed)));
    });
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SEC: z.coerce.number().int().min(60).max(86400).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(60),
  DB_PATH: z.string().min(1).default('./data/mwl.sqlite'),
  CACHE_DIR: z.string().min(1).default('./data/cache'),
  MUSIC_ROOT: z.string().optional(),
  IMPORT_ROOT: z.string().optional(),
  ALLOWED_ORIGINS: z.string().optional(),
  DEBUG_SQL: z.enum(['0', '1']).default('0'),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(7000),
  MAX_TRANSLATE_LENGTH: z.coerce.number().int().min(100).max(50000).default(15000),
  COOKIE_SECURE: z.enum(['0', '1']).optional(),
  TRUST_PROXY: z.string().optional(),
  YT_DLP_PATH: z.string().optional(),
  YT_DLP_COOKIES_FILE: z.string().optional(),
  FFMPEG_PATH: z.string().optional(),
  DISCOVER_ENABLED: z.enum(['0', '1']).default('1'),
  DISCOVER_STREAM_CACHE_MB: z.coerce.number().int().min(50).max(50000).default(1024),
  DISCOVER_STREAM_CACHE_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  FLAC_ONLY_SEARCH: z.enum(['0', '1']).default('0'),
  AUTO_PERSIST_STREAMS: z.enum(['0', '1']).default('1'),
  SLSKD_URL: z.string().optional(),
  SLSKD_API_KEY: z.string().optional(),
  SLSKD_DOWNLOAD_DIR: z.string().optional(),
  LASTFM_API_KEY: z.string().optional(),
  MUSICBRAINZ_CONTACT: z.string().optional(),
  EXTERNAL_METADATA_ENABLED: z.enum(['0', '1']).default('1'),
  AUDIO_ANALYSIS_ENABLED: z.enum(['0', '1']).default('1'),
  AUDIO_ANALYSIS_CONCURRENCY: clampedIntEnv(2, 1, 8),
  REC_REBUILD_INTERVAL_MINUTES: clampedIntEnv(60, 0, 1440),
  REC_HOME_CACHE_TTL_SEC: clampedIntEnv(300, 0, 3600),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  jwtSecret: string;
  jwtSecretBytes: Uint8Array;
  jwtAccessTtlSec: number;
  refreshTokenTtlDays: number;
  dbPath: string;
  cacheDir: string;
  musicRoot: string | null;
  importRoot: string | null;
  allowedOrigins: string[];
  debugSql: boolean;
  upstreamTimeoutMs: number;
  maxTranslateLength: number;
  cookieSecure: boolean;
  trustProxy: boolean | number | string;
  ytDlpPath: string | null;
  ytDlpCookiesFile: string | null;
  ffmpegPath: string | null;
  discoverEnabled: boolean;
  discoverStreamCacheMb: number;
  discoverStreamCacheTtlHours: number;
  flacOnlySearch: boolean;
  autoPersistStreams: boolean;
  slskdUrl: string | null;
  slskdApiKey: string | null;
  slskdDownloadDir: string | null;
  lastfmApiKey: string | null;
  musicBrainzContact: string;
  externalMetadataEnabled: boolean;
  audioAnalysisEnabled: boolean;
  audioAnalysisConcurrency: number;
  recRebuildIntervalMinutes: number;
  recHomeCacheTtlSec: number;
}

function parseTrustProxy(raw: string | undefined): boolean | number | string {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '0' || trimmed.toLowerCase() === 'false') return false;
  if (trimmed === '1' || trimmed.toLowerCase() === 'true') return 1;
  if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
  return trimmed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${details}`);
  }
  const v = parsed.data;
  const allowedOrigins = v.ALLOWED_ORIGINS
    ? v.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

  return {
    nodeEnv: v.NODE_ENV,
    host: v.HOST,
    port: v.PORT,
    jwtSecret: v.JWT_SECRET,
    jwtSecretBytes: new TextEncoder().encode(v.JWT_SECRET),
    jwtAccessTtlSec: v.JWT_ACCESS_TTL_SEC,
    refreshTokenTtlDays: v.REFRESH_TOKEN_TTL_DAYS,
    dbPath: v.DB_PATH === ':memory:' ? ':memory:' : path.resolve(v.DB_PATH),
    cacheDir: path.resolve(v.CACHE_DIR),
    musicRoot: v.MUSIC_ROOT ? path.resolve(v.MUSIC_ROOT) : null,
    importRoot: v.IMPORT_ROOT ? path.resolve(v.IMPORT_ROOT) : null,
    allowedOrigins,
    debugSql: v.DEBUG_SQL === '1',
    upstreamTimeoutMs: v.UPSTREAM_TIMEOUT_MS,
    maxTranslateLength: v.MAX_TRANSLATE_LENGTH,
    cookieSecure: v.COOKIE_SECURE ? v.COOKIE_SECURE === '1' : v.NODE_ENV === 'production',
    trustProxy: parseTrustProxy(v.TRUST_PROXY),
    ytDlpPath: v.YT_DLP_PATH?.trim() || null,
    ytDlpCookiesFile: v.YT_DLP_COOKIES_FILE?.trim() || null,
    ffmpegPath: v.FFMPEG_PATH?.trim() || null,
    discoverEnabled: v.DISCOVER_ENABLED === '1',
    discoverStreamCacheMb: v.DISCOVER_STREAM_CACHE_MB,
    discoverStreamCacheTtlHours: v.DISCOVER_STREAM_CACHE_TTL_HOURS,
    flacOnlySearch: v.FLAC_ONLY_SEARCH === '1',
    autoPersistStreams: v.AUTO_PERSIST_STREAMS === '1',
    slskdUrl: v.SLSKD_URL?.trim() || null,
    slskdApiKey: v.SLSKD_API_KEY?.trim() || null,
    slskdDownloadDir: v.SLSKD_DOWNLOAD_DIR?.trim() ? path.resolve(v.SLSKD_DOWNLOAD_DIR.trim()) : null,
    lastfmApiKey: v.LASTFM_API_KEY?.trim() || null,
    musicBrainzContact: v.MUSICBRAINZ_CONTACT?.trim() || 'MWL-Server/2.0 (self-hosted)',
    externalMetadataEnabled: v.EXTERNAL_METADATA_ENABLED === '1',
    audioAnalysisEnabled: v.AUDIO_ANALYSIS_ENABLED === '1',
    audioAnalysisConcurrency: v.AUDIO_ANALYSIS_CONCURRENCY,
    recRebuildIntervalMinutes: v.REC_REBUILD_INTERVAL_MINUTES,
    recHomeCacheTtlSec: v.REC_HOME_CACHE_TTL_SEC,
  };
}

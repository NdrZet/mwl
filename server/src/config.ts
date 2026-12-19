import path from 'path';
import { z } from 'zod';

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
  ALLOWED_ORIGINS: z.string().optional(),
  DEBUG_SQL: z.enum(['0', '1']).default('0'),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(7000),
  MAX_TRANSLATE_LENGTH: z.coerce.number().int().min(100).max(50000).default(15000),
  COOKIE_SECURE: z.enum(['0', '1']).optional(),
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
  allowedOrigins: string[];
  debugSql: boolean;
  upstreamTimeoutMs: number;
  maxTranslateLength: number;
  cookieSecure: boolean;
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
    allowedOrigins,
    debugSql: v.DEBUG_SQL === '1',
    upstreamTimeoutMs: v.UPSTREAM_TIMEOUT_MS,
    maxTranslateLength: v.MAX_TRANSLATE_LENGTH,
    cookieSecure: v.COOKIE_SECURE ? v.COOKIE_SECURE === '1' : v.NODE_ENV === 'production',
  };
}

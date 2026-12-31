import { execFile } from 'child_process';
import dns from 'dns';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { Readable } from 'stream';
import { promisify } from 'util';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { generateId, normalizeKey, sha256Hex } from '../../utils/crypto';
import { SingleFlight } from '../../utils/http';
import { AUDIO_MIME_BY_EXT, resolveContainedFileAsync, sanitizePathSegment } from '../../utils/paths';
import {
  buildTrackDedupeKey,
  isFlacMimeOrPath,
} from '../../utils/search';
import { getServerSettings, resolveImportRoot } from '../../utils/settings';
import { LibraryScanner } from '../admin/scanner';
import {
  AudioQualityTier,
  LosslessProviderAdapter,
  SlskdLosslessProvider,
  verifyAudioFileQuality,
} from './flac';

const execFileAsync = promisify(execFile);

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; windowsHide?: boolean }
) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

export interface CachedExternalStream {
  filePath: string;
  ext: string;
  contentType: string;
  etag: string;
  sizeBytes: number;
  qualityTier: AudioQualityTier;
  isLossless: boolean;
  bitrateKbps: number | null;
  sampleRate: number | null;
  bitDepth: number | null;
}

export interface LocalTrackMatch {
  trackId: string;
  filePath: string;
  mimeType: string;
  contentEtag: string;
  isLossless: boolean;
  qualityTier: AudioQualityTier;
  bitrateKbps: number | null;
  sampleRate: number | null;
}

interface CachedTrackMetadata {
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  previewUrl: string | null;
  durationSec?: number;
}

interface CachedStreamMetaFile {
  ext: string;
  contentType: string;
  etag: string;
  createdAt: number;
  qualityTier?: AudioQualityTier;
  isLossless?: boolean;
  bitrateKbps?: number | null;
  sampleRate?: number | null;
  bitDepth?: number | null;
}

const TRACK_META_TTL_MS = 24 * 60 * 60 * 1000;
const STREAM_CACHE_META_SUFFIX = '.meta.json';
const EXTERNAL_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export type DiscoverProvider = 'deezer' | 'itunes';

export interface ExternalTrackDto {
  isExternal: true;
  externalId: string;
  provider: DiscoverProvider;
  title: string;
  artist: string;
  artistName: string;
  album: string;
  albumTitle: string;
  durationSec: number;
  coverUrl: string | null;
  isPreview: boolean;
  streamUrl: string;
  canImport: boolean;
  inLibrary: boolean;
  localTrackId: string | null;
  releaseYear: number | null;
  genre: string | null;
  explicit: boolean;
  isLossless: boolean;
  qualityTier: AudioQualityTier;
  audioFormat: string | null;
  losslessAvailable: boolean;
}

export interface ExternalArtistDto {
  externalId: string;
  provider: DiscoverProvider;
  name: string;
  imageUrl: string | null;
  genre: string | null;
  inLibrary: boolean;
  localArtistId: string | null;
}

export interface ExternalAlbumDto {
  externalId: string;
  provider: DiscoverProvider;
  title: string;
  artistName: string;
  coverUrl: string | null;
  releaseYear: number | null;
  trackCount: number | null;
}

export interface ImportJobRow {
  id: string;
  user_id: string;
  provider: string;
  external_id: string;
  title: string;
  artist: string;
  album: string | null;
  cover_url: string | null;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  mode: 'full' | 'preview' | 'none';
  error: string | null;
  local_track_id: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export function formatImportJob(row: ImportJobRow) {
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    externalId: row.external_id,
    title: row.title,
    artist: row.artist,
    album: row.album,
    status: row.status,
    progress: row.progress,
    mode: row.mode,
    error: row.error,
    localTrackId: row.local_track_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    finishedAt: row.finished_at,
  };
}

const AUDIO_HOST_SUFFIXES = ['.dzcdn.net', '.itunes.apple.com', '.mzstatic.com'];
const AUDIO_EXACT_HOSTS = new Set(['audio-ssl.itunes.apple.com', 'cdnt-preview.dzcdn.net']);

const IMAGE_HOST_SUFFIXES = [
  '.dzcdn.net',
  '.mzstatic.com',
  '.archive.org',
  '.theaudiodb.com',
];
const IMAGE_EXACT_HOSTS = new Set([
  'api.deezer.com',
  'coverartarchive.org',
  'www.theaudiodb.com',
]);

export function isHostAllowed(hostname: string, kind: 'audio' | 'image'): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (kind === 'audio') {
    if (AUDIO_EXACT_HOSTS.has(host)) return true;
    return AUDIO_HOST_SUFFIXES.some((s) => host.endsWith(s));
  }
  if (IMAGE_EXACT_HOSTS.has(host)) return true;
  return IMAGE_HOST_SUFFIXES.some((s) => host.endsWith(s));
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

export function isBlockedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  const ver = net.isIP(normalized);
  if (ver === 4) return isPrivateIpv4(normalized);
  if (ver === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA
    if (/^fe[89ab]/.test(normalized)) return true; // Link-local fe80::/10
    if (normalized.startsWith('ff')) return true; // Multicast
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
    if (v4Mapped?.[1]) return isPrivateIpv4(v4Mapped[1]);
    return false;
  }
  return true;
}

export async function validateSafeExternalUrl(
  rawUrl: string,
  kind: 'audio' | 'image',
  lookupFn: (hostname: string) => Promise<Array<{ address: string }>> = (hostname) =>
    dns.promises.lookup(hostname, { all: true })
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('INVALID_URL');
  }
  if (parsed.protocol !== 'https:') throw new Error('DISALLOWED_SCHEME');
  if (parsed.username || parsed.password) throw new Error('DISALLOWED_CREDENTIALS');
  if (parsed.port && parsed.port !== '443') throw new Error('DISALLOWED_PORT');

  const hostname = parsed.hostname.toLowerCase();
  if (net.isIP(hostname) !== 0) {
    // Reject direct IP literals to prevent DNS-allowlist bypasses.
    throw new Error('DISALLOWED_IP_LITERAL');
  }
  if (!isHostAllowed(hostname, kind)) {
    throw new Error('HOST_NOT_ALLOWLISTED');
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookupFn(hostname);
  } catch {
    throw new Error('DNS_LOOKUP_FAILED');
  }
  if (addresses.length === 0) throw new Error('DNS_EMPTY');
  for (const addr of addresses) {
    if (isBlockedIp(addr.address)) {
      throw new Error('PRIVATE_IP_BLOCKED');
    }
  }
  return parsed;
}

export async function safeAllowlistedFetch(
  initialUrl: string,
  kind: 'audio' | 'image',
  init: RequestInit = {},
  maxRedirects = 3
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await validateSafeExternalUrl(currentUrl, kind);
    const res = await fetch(validated.toString(), {
      ...init,
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error('REDIRECT_WITHOUT_LOCATION');
      currentUrl = new URL(loc, validated).toString();
      continue;
    }
    return res;
  }
  throw new Error('TOO_MANY_REDIRECTS');
}

function wrapCoverUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    if (!isHostAllowed(parsed.hostname, 'image')) return null;
    return `/api/v1/discover/cover?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return null;
  }
}

function unwrapCoverUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/v1/discover/cover?')) {
    try {
      const u = new URL(trimmed, 'http://localhost');
      const inner = u.searchParams.get('url');
      if (inner && inner.startsWith('https://')) return inner;
    } catch {
      return null;
    }
    return null;
  }
  return trimmed.startsWith('https://') ? trimmed : null;
}

function upgradeItunesArtwork(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.replace(/\/\d+x\d+bb(\.\w+)$/i, '/600x600bb$1');
}

interface LocalTrackIndexEntry {
  id: string;
  mimeType: string;
  relPath: string;
}

function buildLocalTrackIndex(db: SqliteDb): Map<string, LocalTrackIndexEntry> {
  const rows = db
    .prepare('SELECT id, title, artist_name, mime_type, rel_path FROM tracks WHERE is_available = 1')
    .all() as Array<{ id: string; title: string; artist_name: string; mime_type: string; rel_path: string }>;
  const map = new Map<string, LocalTrackIndexEntry>();
  const setPreferFlac = (key: string, entry: LocalTrackIndexEntry) => {
    const existing = map.get(key);
    if (!existing) {
      map.set(key, entry);
      return;
    }
    if (!isFlacMimeOrPath(existing.mimeType, existing.relPath) && isFlacMimeOrPath(entry.mimeType, entry.relPath)) {
      map.set(key, entry);
    }
  };
  for (const r of rows) {
    const entry: LocalTrackIndexEntry = { id: r.id, mimeType: r.mime_type, relPath: r.rel_path };
    const exactKey = `${normalizeKey(r.title)}::${normalizeKey(r.artist_name)}`;
    setPreferFlac(exactKey, entry);
    const dedupeKey = buildTrackDedupeKey(r.title, r.artist_name);
    setPreferFlac(dedupeKey, entry);
    // Also index by first artist segment for collab tags.
    const primary = r.artist_name.split(/[,;/]|feat\.?|ft\.?/i)[0]?.trim();
    if (primary) {
      const pKey = `${normalizeKey(r.title)}::${normalizeKey(primary)}`;
      setPreferFlac(pKey, entry);
    }
  }
  return map;
}

function buildExternalLinkIndex(db: SqliteDb): Map<string, LocalTrackIndexEntry> {
  const rows = db
    .prepare(`
      SELECT l.provider, l.external_id, t.id, t.mime_type, t.rel_path
      FROM external_track_links l
      JOIN tracks t ON t.id = l.track_id AND t.is_available = 1
    `)
    .all() as Array<{ provider: string; external_id: string; id: string; mime_type: string; rel_path: string }>;
  const map = new Map<string, LocalTrackIndexEntry>();
  for (const r of rows) {
    map.set(`${r.provider}:${r.external_id}`, {
      id: r.id,
      mimeType: r.mime_type,
      relPath: r.rel_path,
    });
  }
  return map;
}

type RawExternalTrack = Omit<
  ExternalTrackDto,
  'inLibrary' | 'localTrackId' | 'canImport' | 'isLossless' | 'qualityTier' | 'audioFormat' | 'losslessAvailable'
>;

function audioFormatFromMimeOrPath(mimeType: string, relPath: string): string | null {
  if (isFlacMimeOrPath(mimeType, relPath)) return 'flac';
  const ext = path.extname(relPath).toLowerCase().replace(/^\./, '');
  if (ext) return ext;
  const mime = mimeType.toLowerCase();
  if (mime.includes('mpeg')) return 'mp3';
  if (mime.includes('mp4')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('wav')) return 'wav';
  return null;
}

function buildLocalArtistIndex(db: SqliteDb): Map<string, string> {
  const rows = db
    .prepare(`
      SELECT DISTINCT ar.id, ar.norm_name
      FROM artists ar
      JOIN track_artists ta ON ta.artist_id = ar.id
      JOIN tracks t ON t.id = ta.track_id AND t.is_available = 1
    `)
    .all() as Array<{ id: string; norm_name: string }>;
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.norm_name, r.id);
  return map;
}

function extractYear(rawDate: string | undefined | null): number | null {
  if (!rawDate) return null;
  const m = /^(\d{4})/.exec(rawDate);
  if (!m?.[1]) return null;
  const y = Number.parseInt(m[1], 10);
  return Number.isFinite(y) && y >= 1900 && y <= 2100 ? y : null;
}

async function checkExecutable(
  candidate: string,
  runner: ExecFileRunner
): Promise<string | null> {
  try {
    await runner(candidate, ['--version'], { timeout: 5000, windowsHide: true });
    return candidate;
  } catch {
    return null;
  }
}

export class DiscoverService {
  private readonly cancelledImportIds = new Set<string>();
  private readonly streamFlight = new SingleFlight<CachedExternalStream | null>();
  private readonly ingestFlight = new SingleFlight<string | null>();
  private binaryCache: { checkedAt: number; ytDlp: string | null; ffmpeg: string | null; ytDlpKey: string } | null = null;
  private readonly execFileFn: ExecFileRunner;
  private readonly injectedLosslessProvider?: LosslessProviderAdapter | null;

  constructor(
    private readonly config: AppConfig,
    private readonly db: SqliteDb,
    private readonly scanner: LibraryScanner,
    execFileFn?: ExecFileRunner,
    losslessProvider?: LosslessProviderAdapter | null
  ) {
    this.execFileFn = execFileFn ?? ((file, args, options) => execFileAsync(file, args, options));
    this.injectedLosslessProvider = losslessProvider;
    // Mark stale queued/running import jobs as failed on startup.
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE import_jobs
        SET status = 'failed', error = 'Interrupted by server restart', updated_at = ?, finished_at = ?
        WHERE status IN ('queued', 'running')
      `)
      .run(nowIso, nowIso);
  }

  getLosslessProvider(): LosslessProviderAdapter | null {
    if (this.injectedLosslessProvider !== undefined) {
      return this.injectedLosslessProvider && this.injectedLosslessProvider.isConfigured()
        ? this.injectedLosslessProvider
        : null;
    }
    const settings = getServerSettings(this.db, this.config);
    if (settings.losslessProvider !== 'slskd') return null;
    const provider = new SlskdLosslessProvider({
      slskdUrl: settings.slskdUrl,
      slskdApiKey: this.config.slskdApiKey,
      slskdDownloadDir: settings.slskdDownloadDir,
      timeoutMs: this.config.upstreamTimeoutMs,
    });
    return provider.isConfigured() ? provider : null;
  }

  isLosslessConfigured(): boolean {
    return this.getLosslessProvider() !== null;
  }

  private getCache<T>(key: string): T | null {
    const row = this.db
      .prepare('SELECT payload_json, expires_at FROM external_cache WHERE cache_key = ?')
      .get(key) as { payload_json: string; expires_at: string } | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM external_cache WHERE cache_key = ?').run(key);
      return null;
    }
    try {
      return JSON.parse(row.payload_json) as T;
    } catch {
      return null;
    }
  }

  private setCache(key: string, payload: unknown, ttlMs: number): void {
    const now = Date.now();
    const createdAt = new Date(now).toISOString();
    const expiresAt = new Date(now + ttlMs).toISOString();
    this.db
      .prepare(`
        INSERT OR REPLACE INTO external_cache (cache_key, payload_json, expires_at, created_at)
        VALUES (?, ?, ?, ?)
      `)
      .run(key, JSON.stringify(payload), expiresAt, createdAt);
  }

  async detectBinaries(): Promise<{ ytDlp: string | null; ffmpeg: string | null }> {
    const settings = getServerSettings(this.db, this.config);
    const ytDlpKey = `${settings.ytDlpPath ?? ''}|${this.config.ytDlpPath ?? ''}`;
    if (
      this.binaryCache &&
      this.binaryCache.ytDlpKey === ytDlpKey &&
      Date.now() - this.binaryCache.checkedAt < 60_000
    ) {
      return { ytDlp: this.binaryCache.ytDlp, ffmpeg: this.binaryCache.ffmpeg };
    }

    const ytCandidates = [
      settings.ytDlpPath,
      this.config.ytDlpPath,
      'yt-dlp',
      'yt-dlp.exe',
    ].filter((v): v is string => Boolean(v && v.trim()));

    let ytDlp: string | null = null;
    for (const c of ytCandidates) {
      if (!/[;&|`$<>]/.test(c)) {
        const found = await checkExecutable(c, this.execFileFn);
        if (found) {
          ytDlp = found;
          break;
        }
      }
    }

    const ffmpegCandidates = [
      this.config.ffmpegPath,
      'ffmpeg',
      ...(process.platform === 'win32' ? ['C:\\ffmpeg\\bin\\ffmpeg.exe'] : []),
    ].filter((v): v is string => Boolean(v && v.trim()));

    let ffmpeg: string | null = null;
    for (const c of ffmpegCandidates) {
      try {
        await this.execFileFn(c, ['-version'], { timeout: 5000, windowsHide: true });
        ffmpeg = c;
        break;
      } catch {
        continue;
      }
    }

    this.binaryCache = { checkedAt: Date.now(), ytDlp, ffmpeg, ytDlpKey };
    return { ytDlp, ffmpeg };
  }

  private buildYtDlpBaseArgs(ffmpeg: string | null): string[] {
    const args = ['--no-playlist', '--no-warnings', '--no-cache-dir'];
    if (ffmpeg) {
      args.unshift('--ffmpeg-location', path.dirname(ffmpeg));
    }
    if (this.config.ytDlpCookiesFile && fs.existsSync(this.config.ytDlpCookiesFile)) {
      args.push('--cookies', this.config.ytDlpCookiesFile);
    }
    return args;
  }

  async getCapabilities() {
    const settings = getServerSettings(this.db, this.config);
    const { ytDlp } = await this.detectBinaries();
    const importRoot = resolveImportRoot(this.db, this.config);
    const lossless = this.getLosslessProvider();
    const losslessExternalAvailable = lossless !== null;
    const importerAvailable = Boolean(ytDlp) || losslessExternalAvailable;
    const importRootConfigured = Boolean(importRoot);
    const canImport =
      importRootConfigured && (importerAvailable || settings.allowPreviewImport);

    return {
      enabled: settings.discoverEnabled,
      providers: ['deezer', 'itunes'],
      canFullStream: settings.discoverEnabled && (Boolean(ytDlp) || losslessExternalAvailable),
      canPreviewStream: settings.discoverEnabled,
      canImport,
      importerAvailable,
      importRootConfigured,
      flacOnlySearch: settings.flacOnlySearch,
      autoPersistStreams: settings.autoPersistStreams && importRootConfigured,
      losslessProviders: lossless ? [lossless.id] : [],
      losslessExternalAvailable,
    };
  }

  private cacheTrackMetadata(
    provider: DiscoverProvider,
    externalId: string,
    meta: CachedTrackMetadata
  ): void {
    if (!meta.title || !meta.artist) return;
    const key = `discover:track:${provider}:${externalId}`;
    this.setCache(key, meta, TRACK_META_TTL_MS);
  }

  private cacheTrackListMetadata(tracks: RawExternalTrack[]): void {
    for (const t of tracks) {
      this.cacheTrackMetadata(t.provider, t.externalId, {
        title: t.title,
        artist: t.artistName || t.artist,
        album: t.albumTitle || t.album,
        coverUrl: unwrapCoverUrl(t.coverUrl),
        previewUrl: null,
        durationSec: t.durationSec > 0 ? t.durationSec : undefined,
      });
    }
  }

  private async fetchJson<T>(url: string): Promise<T | null> {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
        signal: AbortSignal.timeout(this.config.upstreamTimeoutMs),
      });
      if (!res.ok) return null;
      return (await res.json()) as T;
    } catch {
      return null;
    }
  }

  private decorateTracks(
    rawTracks: RawExternalTrack[],
    canImport: boolean,
    canFullStream = false,
    losslessAvailable = false
  ): ExternalTrackDto[] {
    const localIdx = buildLocalTrackIndex(this.db);
    const linkIdx = buildExternalLinkIndex(this.db);
    return rawTracks.map((t) => {
      const linkMatch = linkIdx.get(`${t.provider}:${t.externalId}`);
      const exactKey = `${normalizeKey(t.title)}::${normalizeKey(t.artistName)}`;
      const dedupeKey = buildTrackDedupeKey(t.title, t.artistName);
      const localMatch = linkMatch ?? localIdx.get(exactKey) ?? localIdx.get(dedupeKey) ?? null;
      const isFlac = localMatch ? isFlacMimeOrPath(localMatch.mimeType, localMatch.relPath) : false;
      const qualityTier: AudioQualityTier = localMatch
        ? isFlac
          ? 'lossless'
          : 'lossy'
        : losslessAvailable
          ? 'unknown'
          : canFullStream
            ? 'lossy'
            : 'preview';
      return {
        ...t,
        isPreview: localMatch ? false : !canFullStream,
        canImport,
        inLibrary: localMatch !== null,
        localTrackId: localMatch?.id ?? null,
        isLossless: isFlac,
        qualityTier,
        audioFormat: localMatch ? audioFormatFromMimeOrPath(localMatch.mimeType, localMatch.relPath) : null,
        losslessAvailable: isFlac || losslessAvailable,
      };
    });
  }

  private decorateArtists(
    rawArtists: Array<Omit<ExternalArtistDto, 'inLibrary' | 'localArtistId'>>
  ): ExternalArtistDto[] {
    const localIdx = buildLocalArtistIndex(this.db);
    return rawArtists.map((a) => {
      const localArtistId = localIdx.get(normalizeKey(a.name)) ?? null;
      return {
        ...a,
        inLibrary: localArtistId !== null,
        localArtistId,
      };
    });
  }

  private mapDeezerTrack(item: Record<string, unknown>): RawExternalTrack | null {
    const id = item.id !== undefined ? String(item.id) : '';
    const title = typeof item.title === 'string' ? item.title.trim() : '';
    const artistObj = (item.artist ?? {}) as Record<string, unknown>;
    const albumObj = (item.album ?? {}) as Record<string, unknown>;
    const artistName = typeof artistObj.name === 'string' ? artistObj.name.trim() : '';
    const albumTitle = typeof albumObj.title === 'string' ? albumObj.title.trim() : '';
    if (!id || !title || !artistName) return null;
    const rawCover =
      (albumObj.cover_xl as string | undefined) ??
      (albumObj.cover_big as string | undefined) ??
      (albumObj.cover_medium as string | undefined) ??
      (artistObj.picture_big as string | undefined);
    return {
      isExternal: true,
      externalId: id,
      provider: 'deezer',
      title,
      artist: artistName,
      artistName,
      album: albumTitle,
      albumTitle,
      durationSec: typeof item.duration === 'number' && Number.isFinite(item.duration) ? item.duration : 0,
      coverUrl: wrapCoverUrl(rawCover),
      isPreview: true,
      streamUrl: `/api/v1/discover/stream/deezer/${encodeURIComponent(id)}`,
      releaseYear: extractYear(typeof item.release_date === 'string' ? item.release_date : null),
      genre: null,
      explicit: Boolean(item.explicit_lyrics),
    };
  }

  private mapItunesTrack(item: Record<string, unknown>): RawExternalTrack | null {
    const id = item.trackId !== undefined ? String(item.trackId) : '';
    const title = typeof item.trackName === 'string' ? item.trackName.trim() : '';
    const artistName = typeof item.artistName === 'string' ? item.artistName.trim() : '';
    const albumTitle = typeof item.collectionName === 'string' ? item.collectionName.trim() : '';
    if (!id || !title || !artistName) return null;
    const rawCover = upgradeItunesArtwork(
      typeof item.artworkUrl100 === 'string' ? item.artworkUrl100 : null
    );
    const ms = typeof item.trackTimeMillis === 'number' && Number.isFinite(item.trackTimeMillis)
      ? item.trackTimeMillis
      : 0;
    return {
      isExternal: true,
      externalId: id,
      provider: 'itunes',
      title,
      artist: artistName,
      artistName,
      album: albumTitle,
      albumTitle,
      durationSec: Math.round(ms / 1000),
      coverUrl: wrapCoverUrl(rawCover),
      isPreview: true,
      streamUrl: `/api/v1/discover/stream/itunes/${encodeURIComponent(id)}`,
      releaseYear: extractYear(typeof item.releaseDate === 'string' ? item.releaseDate : null),
      genre: typeof item.primaryGenreName === 'string' ? item.primaryGenreName : null,
      explicit: item.trackExplicitness === 'explicit',
    };
  }

  async search(
    q: string,
    type: 'all' | 'track' | 'artist' | 'album' = 'all',
    limit = 20
  ): Promise<{
    tracks: ExternalTrackDto[];
    artists: ExternalArtistDto[];
    albums: ExternalAlbumDto[];
  }> {
    const settings = getServerSettings(this.db, this.config);
    if (!settings.discoverEnabled) {
      return { tracks: [], artists: [], albums: [] };
    }

    const caps = await this.getCapabilities();
    const cacheKey = `discover:search:${settings.discoverDefaultProvider}:${type}:${limit}:${normalizeKey(q)}`;
    const cached = this.getCache<{
      tracks: RawExternalTrack[];
      artists: Array<Omit<ExternalArtistDto, 'inLibrary' | 'localArtistId'>>;
      albums: ExternalAlbumDto[];
    }>(cacheKey);

    if (cached) {
      this.cacheTrackListMetadata(cached.tracks);
      return {
        tracks: this.decorateTracks(cached.tracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable),
        artists: this.decorateArtists(cached.artists),
        albums: cached.albums,
      };
    }

    const rawTracks: RawExternalTrack[] = [];
    const rawArtists: Array<Omit<ExternalArtistDto, 'inLibrary' | 'localArtistId'>> = [];
    const rawAlbums: ExternalAlbumDto[] = [];

    const wantTracks = type === 'all' || type === 'track';
    const wantArtists = type === 'all' || type === 'artist';
    const wantAlbums = type === 'all' || type === 'album';

    const order: DiscoverProvider[] =
      settings.discoverDefaultProvider === 'itunes' ? ['itunes', 'deezer'] : ['deezer', 'itunes'];

    for (const provider of order) {
      if (provider === 'deezer') {
        const jobs: Promise<void>[] = [];
        if (wantTracks && rawTracks.length === 0) {
          const u = new URL('https://api.deezer.com/search');
          u.searchParams.set('q', q);
          u.searchParams.set('limit', String(limit));
          jobs.push(
            this.fetchJson<{ data?: Array<Record<string, unknown>> }>(u.toString()).then((res) => {
              for (const item of res?.data ?? []) {
                const mapped = this.mapDeezerTrack(item);
                if (mapped) rawTracks.push(mapped);
              }
            })
          );
        }
        if (wantArtists && rawArtists.length === 0) {
          const u = new URL('https://api.deezer.com/search/artist');
          u.searchParams.set('q', q);
          u.searchParams.set('limit', String(Math.min(limit, 15)));
          jobs.push(
            this.fetchJson<{ data?: Array<Record<string, unknown>> }>(u.toString()).then((res) => {
              for (const item of res?.data ?? []) {
                const id = item.id !== undefined ? String(item.id) : '';
                const name = typeof item.name === 'string' ? item.name.trim() : '';
                if (!id || !name) continue;
                rawArtists.push({
                  externalId: id,
                  provider: 'deezer',
                  name,
                  imageUrl: wrapCoverUrl(
                    (item.picture_xl as string | undefined) ??
                      (item.picture_big as string | undefined) ??
                      (item.picture_medium as string | undefined)
                  ),
                  genre: null,
                });
              }
            })
          );
        }
        if (wantAlbums && rawAlbums.length === 0) {
          const u = new URL('https://api.deezer.com/search/album');
          u.searchParams.set('q', q);
          u.searchParams.set('limit', String(Math.min(limit, 15)));
          jobs.push(
            this.fetchJson<{ data?: Array<Record<string, unknown>> }>(u.toString()).then((res) => {
              for (const item of res?.data ?? []) {
                const id = item.id !== undefined ? String(item.id) : '';
                const title = typeof item.title === 'string' ? item.title.trim() : '';
                const artistObj = (item.artist ?? {}) as Record<string, unknown>;
                const artistName = typeof artistObj.name === 'string' ? artistObj.name.trim() : 'Unknown Artist';
                if (!id || !title) continue;
                rawAlbums.push({
                  externalId: id,
                  provider: 'deezer',
                  title,
                  artistName,
                  coverUrl: wrapCoverUrl(
                    (item.cover_xl as string | undefined) ??
                      (item.cover_big as string | undefined) ??
                      (item.cover_medium as string | undefined)
                  ),
                  releaseYear: null,
                  trackCount: typeof item.nb_tracks === 'number' ? item.nb_tracks : null,
                });
              }
            })
          );
        }
        await Promise.all(jobs);
      } else {
        const jobs: Promise<void>[] = [];
        if (wantTracks && rawTracks.length === 0) {
          const u = new URL('https://itunes.apple.com/search');
          u.searchParams.set('term', q);
          u.searchParams.set('media', 'music');
          u.searchParams.set('entity', 'song');
          u.searchParams.set('limit', String(limit));
          jobs.push(
            this.fetchJson<{ results?: Array<Record<string, unknown>> }>(u.toString()).then((res) => {
              for (const item of res?.results ?? []) {
                const mapped = this.mapItunesTrack(item);
                if (mapped) rawTracks.push(mapped);
              }
            })
          );
        }
        if (wantArtists && rawArtists.length === 0) {
          const u = new URL('https://itunes.apple.com/search');
          u.searchParams.set('term', q);
          u.searchParams.set('media', 'music');
          u.searchParams.set('entity', 'musicArtist');
          u.searchParams.set('limit', String(Math.min(limit, 15)));
          jobs.push(
            this.fetchJson<{ results?: Array<Record<string, unknown>> }>(u.toString()).then((res) => {
              for (const item of res?.results ?? []) {
                const id = item.artistId !== undefined ? String(item.artistId) : '';
                const name = typeof item.artistName === 'string' ? item.artistName.trim() : '';
                if (!id || !name) continue;
                rawArtists.push({
                  externalId: id,
                  provider: 'itunes',
                  name,
                  imageUrl: null,
                  genre: typeof item.primaryGenreName === 'string' ? item.primaryGenreName : null,
                });
              }
            })
          );
        }
        if (wantAlbums && rawAlbums.length === 0) {
          const u = new URL('https://itunes.apple.com/search');
          u.searchParams.set('term', q);
          u.searchParams.set('media', 'music');
          u.searchParams.set('entity', 'album');
          u.searchParams.set('limit', String(Math.min(limit, 15)));
          jobs.push(
            this.fetchJson<{ results?: Array<Record<string, unknown>> }>(u.toString()).then((res) => {
              for (const item of res?.results ?? []) {
                const id = item.collectionId !== undefined ? String(item.collectionId) : '';
                const title = typeof item.collectionName === 'string' ? item.collectionName.trim() : '';
                const artistName = typeof item.artistName === 'string' ? item.artistName.trim() : 'Unknown Artist';
                if (!id || !title) continue;
                rawAlbums.push({
                  externalId: id,
                  provider: 'itunes',
                  title,
                  artistName,
                  coverUrl: wrapCoverUrl(
                    upgradeItunesArtwork(
                      typeof item.artworkUrl100 === 'string' ? item.artworkUrl100 : null
                    )
                  ),
                  releaseYear: extractYear(typeof item.releaseDate === 'string' ? item.releaseDate : null),
                  trackCount: typeof item.trackCount === 'number' ? item.trackCount : null,
                });
              }
            })
          );
        }
        await Promise.all(jobs);
      }
    }

    if (rawTracks.length > 0 || rawArtists.length > 0 || rawAlbums.length > 0) {
      this.setCache(cacheKey, { tracks: rawTracks, artists: rawArtists, albums: rawAlbums }, 10 * 60_000);
      this.cacheTrackListMetadata(rawTracks);
    }

    return {
      tracks: this.decorateTracks(rawTracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable),
      artists: this.decorateArtists(rawArtists),
      albums: rawAlbums,
    };
  }

  async trending(limit = 20): Promise<{ tracks: ExternalTrackDto[]; provider: string }> {
    const settings = getServerSettings(this.db, this.config);
    if (!settings.discoverEnabled) {
      return { tracks: [], provider: settings.discoverDefaultProvider };
    }
    const caps = await this.getCapabilities();
    const cacheKey = `discover:trending:${settings.discoverDefaultProvider}:${limit}`;
    const cached = this.getCache<{
      provider: string;
      tracks: RawExternalTrack[];
    }>(cacheKey);
    if (cached) {
      this.cacheTrackListMetadata(cached.tracks);
      return {
        provider: cached.provider,
        tracks: this.decorateTracks(cached.tracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable),
      };
    }

    const order: DiscoverProvider[] =
      settings.discoverDefaultProvider === 'itunes' ? ['itunes', 'deezer'] : ['deezer', 'itunes'];

    for (const provider of order) {
      if (provider === 'deezer') {
        const res = await this.fetchJson<{ data?: Array<Record<string, unknown>> }>(
          `https://api.deezer.com/chart/0/tracks?limit=${encodeURIComponent(String(limit))}`
        );
        const tracks = (res?.data ?? [])
          .map((item) => this.mapDeezerTrack(item))
          .filter((x): x is NonNullable<typeof x> => x !== null);
        if (tracks.length > 0) {
          this.setCache(cacheKey, { provider: 'deezer', tracks }, 30 * 60_000);
          this.cacheTrackListMetadata(tracks);
          return { provider: 'deezer', tracks: this.decorateTracks(tracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable) };
        }
      } else {
        const res = await this.fetchJson<{
          feed?: { entry?: Array<Record<string, unknown>> };
        }>(`https://itunes.apple.com/us/rss/topsongs/limit=${encodeURIComponent(String(limit))}/json`);
        const entries = res?.feed?.entry ?? [];
        const tracks: RawExternalTrack[] = [];
        for (const entry of entries) {
          const idObj = (entry.id ?? {}) as { attributes?: Record<string, string> };
          const id = idObj.attributes?.['im:id'] ?? '';
          const nameObj = (entry['im:name'] ?? {}) as { label?: string };
          const artistObj = (entry['im:artist'] ?? {}) as { label?: string };
          const colObj = (entry['im:collection'] ?? {}) as { 'im:name'?: { label?: string } };
          const imgs = Array.isArray(entry['im:image'])
            ? (entry['im:image'] as Array<{ label?: string }>)
            : [];
          const lastImg = imgs.length > 0 ? imgs[imgs.length - 1]?.label : null;
          const catObj = (entry.category ?? {}) as { attributes?: { term?: string } };
          const relObj = (entry['im:releaseDate'] ?? {}) as { label?: string };
          if (!id || !nameObj.label || !artistObj.label) continue;
          tracks.push({
            isExternal: true,
            externalId: id,
            provider: 'itunes',
            title: nameObj.label,
            artist: artistObj.label,
            artistName: artistObj.label,
            album: colObj['im:name']?.label ?? '',
            albumTitle: colObj['im:name']?.label ?? '',
            durationSec: 0,
            coverUrl: wrapCoverUrl(upgradeItunesArtwork(lastImg)),
            isPreview: true,
            streamUrl: `/api/v1/discover/stream/itunes/${encodeURIComponent(id)}`,
            releaseYear: extractYear(relObj.label),
            genre: catObj.attributes?.term ?? null,
            explicit: false,
          });
        }
        if (tracks.length > 0) {
          this.setCache(cacheKey, { provider: 'itunes', tracks }, 30 * 60_000);
          this.cacheTrackListMetadata(tracks);
          return { provider: 'itunes', tracks: this.decorateTracks(tracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable) };
        }
      }
    }

    return { tracks: [], provider: settings.discoverDefaultProvider };
  }

  async related(
    artist: string,
    track = '',
    limit = 20
  ): Promise<{ tracks: ExternalTrackDto[]; artists: ExternalArtistDto[] }> {
    const settings = getServerSettings(this.db, this.config);
    if (!settings.discoverEnabled || (!artist.trim() && !track.trim())) {
      return { tracks: [], artists: [] };
    }
    const caps = await this.getCapabilities();
    const cacheKey = `discover:related:${limit}:${normalizeKey(artist)}::${normalizeKey(track)}`;
    const cached = this.getCache<{
      tracks: RawExternalTrack[];
      artists: Array<Omit<ExternalArtistDto, 'inLibrary' | 'localArtistId'>>;
    }>(cacheKey);
    if (cached) {
      this.cacheTrackListMetadata(cached.tracks);
      return {
        tracks: this.decorateTracks(cached.tracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable),
        artists: this.decorateArtists(cached.artists),
      };
    }

    const rawTracks: RawExternalTrack[] = [];
    const rawArtists: Array<Omit<ExternalArtistDto, 'inLibrary' | 'localArtistId'>> = [];

    if (artist.trim()) {
      const dzSearchUrl = new URL('https://api.deezer.com/search/artist');
      dzSearchUrl.searchParams.set('q', artist.trim());
      dzSearchUrl.searchParams.set('limit', '3');
      const found = await this.fetchJson<{ data?: Array<{ id?: number; name?: string }> }>(
        dzSearchUrl.toString()
      );
      const targetNorm = normalizeKey(artist);
      const artistHit =
        (found?.data ?? []).find((a) => a.name && normalizeKey(a.name) === targetNorm) ??
        found?.data?.[0];

      if (artistHit?.id) {
        const [relRes, topRes] = await Promise.all([
          this.fetchJson<{ data?: Array<Record<string, unknown>> }>(
            `https://api.deezer.com/artist/${encodeURIComponent(String(artistHit.id))}/related?limit=${Math.min(limit, 15)}`
          ),
          this.fetchJson<{ data?: Array<Record<string, unknown>> }>(
            `https://api.deezer.com/artist/${encodeURIComponent(String(artistHit.id))}/top?limit=${Math.min(limit, 15)}`
          ),
        ]);
        for (const item of relRes?.data ?? []) {
          const id = item.id !== undefined ? String(item.id) : '';
          const name = typeof item.name === 'string' ? item.name.trim() : '';
          if (!id || !name) continue;
          rawArtists.push({
            externalId: id,
            provider: 'deezer',
            name,
            imageUrl: wrapCoverUrl(
              (item.picture_xl as string | undefined) ??
                (item.picture_big as string | undefined) ??
                (item.picture_medium as string | undefined)
            ),
            genre: null,
          });
        }
        for (const item of topRes?.data ?? []) {
          const mapped = this.mapDeezerTrack(item);
          if (mapped) rawTracks.push(mapped);
        }

        // Pull 1-2 top tracks from the top related artists to broaden radio discovery.
        if (rawArtists.length > 0 && rawTracks.length < limit) {
          const extra = await Promise.all(
            rawArtists.slice(0, 3).map((ra) =>
              this.fetchJson<{ data?: Array<Record<string, unknown>> }>(
                `https://api.deezer.com/artist/${encodeURIComponent(ra.externalId)}/top?limit=3`
              )
            )
          );
          for (const er of extra) {
            for (const item of er?.data ?? []) {
              const mapped = this.mapDeezerTrack(item);
              if (mapped && !rawTracks.some((t) => t.externalId === mapped.externalId)) {
                rawTracks.push(mapped);
              }
            }
          }
        }
      }
    }

    if (rawTracks.length === 0 && (track.trim() || artist.trim())) {
      const searchRes = await this.search(`${artist} ${track}`.trim(), 'track', limit);
      return { tracks: searchRes.tracks, artists: this.decorateArtists(rawArtists) };
    }

    const trimmedTracks = rawTracks.slice(0, limit);
    const trimmedArtists = rawArtists.slice(0, limit);
    if (trimmedTracks.length > 0 || trimmedArtists.length > 0) {
      this.setCache(cacheKey, { tracks: trimmedTracks, artists: trimmedArtists }, 60 * 60_000);
      this.cacheTrackListMetadata(trimmedTracks);
    }

    return {
      tracks: this.decorateTracks(trimmedTracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable),
      artists: this.decorateArtists(trimmedArtists),
    };
  }

  async resolveTrackMetadata(
    provider: DiscoverProvider,
    externalId: string
  ): Promise<CachedTrackMetadata | null> {
    if (!EXTERNAL_ID_RE.test(externalId)) return null;
    const cacheKey = `discover:track:${provider}:${externalId}`;
    const cached = this.getCache<CachedTrackMetadata>(cacheKey);
    if (cached && cached.title && cached.artist) {
      return cached;
    }

    if (provider === 'deezer') {
      const data = await this.fetchJson<{
        title?: string;
        duration?: number;
        preview?: string;
        artist?: { name?: string };
        album?: { title?: string; cover_xl?: string; cover_big?: string };
        error?: unknown;
      }>(`https://api.deezer.com/track/${encodeURIComponent(externalId)}`);
      if (!data || data.error || !data.title || !data.artist?.name) return null;
      const meta: CachedTrackMetadata = {
        title: data.title.trim(),
        artist: data.artist.name.trim(),
        album: data.album?.title?.trim() ?? '',
        coverUrl: data.album?.cover_xl ?? data.album?.cover_big ?? null,
        previewUrl: typeof data.preview === 'string' && data.preview.trim() ? data.preview.trim() : null,
        durationSec: typeof data.duration === 'number' && Number.isFinite(data.duration) ? data.duration : undefined,
      };
      this.cacheTrackMetadata(provider, externalId, meta);
      return meta;
    }

    const data = await this.fetchJson<{
      results?: Array<{
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        artworkUrl100?: string;
        previewUrl?: string;
      }>;
    }>(`https://itunes.apple.com/lookup?id=${encodeURIComponent(externalId)}`);
    const hit = data?.results?.[0];
    if (!hit?.trackName || !hit?.artistName) return null;
    const meta: CachedTrackMetadata = {
      title: hit.trackName.trim(),
      artist: hit.artistName.trim(),
      album: hit.collectionName?.trim() ?? '',
      coverUrl: upgradeItunesArtwork(hit.artworkUrl100),
      previewUrl: typeof hit.previewUrl === 'string' && hit.previewUrl.trim() ? hit.previewUrl.trim() : null,
    };
    this.cacheTrackMetadata(provider, externalId, meta);
    return meta;
  }

  linkExternalToLocalTrack(
    provider: DiscoverProvider,
    externalId: string,
    trackId: string,
    qualityTier: AudioQualityTier,
    isLossless: boolean
  ): void {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO external_track_links (provider, external_id, track_id, quality_tier, is_lossless, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(provider, external_id) DO UPDATE SET
          track_id = excluded.track_id,
          quality_tier = excluded.quality_tier,
          is_lossless = excluded.is_lossless
      `)
      .run(provider, externalId, trackId, qualityTier, isLossless ? 1 : 0, nowIso);
  }

  async findLocalTrackForExternal(
    provider: DiscoverProvider,
    externalId: string,
    metaHint?: { title?: string; artist?: string }
  ): Promise<LocalTrackMatch | null> {
    if (!EXTERNAL_ID_RE.test(externalId)) return null;

    const linked = this.db
      .prepare(`
        SELECT t.id, t.rel_path, t.mime_type, t.content_etag, t.bitrate_kbps, t.sample_rate, r.path AS root_path
        FROM external_track_links l
        JOIN tracks t ON t.id = l.track_id AND t.is_available = 1
        JOIN library_roots r ON r.id = t.root_id
        WHERE l.provider = ? AND l.external_id = ?
      `)
      .get(provider, externalId) as
      | {
          id: string;
          rel_path: string;
          mime_type: string;
          content_etag: string;
          bitrate_kbps: number | null;
          sample_rate: number | null;
          root_path: string;
        }
      | undefined;

    if (linked) {
      const filePath = await resolveContainedFileAsync(linked.root_path, linked.rel_path);
      if (filePath) {
        const isFlac = isFlacMimeOrPath(linked.mime_type, linked.rel_path);
        return {
          trackId: linked.id,
          filePath,
          mimeType: linked.mime_type,
          contentEtag: linked.content_etag,
          isLossless: isFlac,
          qualityTier: isFlac ? 'lossless' : 'lossy',
          bitrateKbps: linked.bitrate_kbps,
          sampleRate: linked.sample_rate,
        };
      }
    }

    const title = metaHint?.title?.trim() || '';
    const artist = metaHint?.artist?.trim() || '';
    let resolvedMeta: { title: string; artist: string } | null =
      title && artist ? { title, artist } : null;
    if (!resolvedMeta) {
      const cachedMeta = this.getCache<CachedTrackMetadata>(`discover:track:${provider}:${externalId}`);
      if (cachedMeta?.title && cachedMeta?.artist) {
        resolvedMeta = { title: cachedMeta.title, artist: cachedMeta.artist };
      }
    }
    if (!resolvedMeta) {
      const fetched = await this.resolveTrackMetadata(provider, externalId);
      if (fetched?.title && fetched?.artist) {
        resolvedMeta = { title: fetched.title, artist: fetched.artist };
      }
    }
    if (!resolvedMeta) return null;

    const targetDedupe = buildTrackDedupeKey(resolvedMeta.title, resolvedMeta.artist);
    const candidates = this.db
      .prepare(`
        SELECT t.id, t.title, t.artist_name, t.rel_path, t.mime_type, t.content_etag,
               t.bitrate_kbps, t.sample_rate, r.path AS root_path
        FROM tracks t
        JOIN library_roots r ON r.id = t.root_id
        WHERE t.is_available = 1
      `)
      .all() as Array<{
      id: string;
      title: string;
      artist_name: string;
      rel_path: string;
      mime_type: string;
      content_etag: string;
      bitrate_kbps: number | null;
      sample_rate: number | null;
      root_path: string;
    }>;

    const matched = candidates
      .filter((c) => buildTrackDedupeKey(c.title, c.artist_name) === targetDedupe)
      .sort((a, b) => {
        const aFlac = isFlacMimeOrPath(a.mime_type, a.rel_path) ? 1 : 0;
        const bFlac = isFlacMimeOrPath(b.mime_type, b.rel_path) ? 1 : 0;
        return bFlac - aFlac;
      });

    for (const hit of matched) {
      const filePath = await resolveContainedFileAsync(hit.root_path, hit.rel_path);
      if (filePath) {
        const isFlac = isFlacMimeOrPath(hit.mime_type, hit.rel_path);
        const tier: AudioQualityTier = isFlac ? 'lossless' : 'lossy';
        this.linkExternalToLocalTrack(provider, externalId, hit.id, tier, isFlac);
        return {
          trackId: hit.id,
          filePath,
          mimeType: hit.mime_type,
          contentEtag: hit.content_etag,
          isLossless: isFlac,
          qualityTier: tier,
          bitrateKbps: hit.bitrate_kbps,
          sampleRate: hit.sample_rate,
        };
      }
    }

    return null;
  }

  async fetchExternalArtistDetail(provider: DiscoverProvider, externalId: string) {
    if (!EXTERNAL_ID_RE.test(externalId)) return null;
    const caps = await this.getCapabilities();
    if (!caps.enabled) return null;

    if (provider === 'deezer') {
      const [artist, topRes, albumsRes] = await Promise.all([
        this.fetchJson<Record<string, unknown>>(
          `https://api.deezer.com/artist/${encodeURIComponent(externalId)}`
        ),
        this.fetchJson<{ data?: Array<Record<string, unknown>> }>(
          `https://api.deezer.com/artist/${encodeURIComponent(externalId)}/top?limit=25`
        ),
        this.fetchJson<{ data?: Array<Record<string, unknown>> }>(
          `https://api.deezer.com/artist/${encodeURIComponent(externalId)}/albums?limit=25`
        ),
      ]);
      if (!artist || artist.error || typeof artist.name !== 'string') return null;
      const rawTracks = (topRes?.data ?? [])
        .map((item) => this.mapDeezerTrack(item))
        .filter((x): x is RawExternalTrack => x !== null);
      this.cacheTrackListMetadata(rawTracks);
      const tracks = this.decorateTracks(rawTracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable);
      const thumbUrl = wrapCoverUrl(
        (artist.picture_xl as string | undefined) ??
          (artist.picture_big as string | undefined) ??
          (artist.picture_medium as string | undefined)
      );
      const albums = (albumsRes?.data ?? []).map((al) => ({
        id: `ext:deezer:${String(al.id ?? '')}`,
        isExternal: true as const,
        provider: 'deezer' as const,
        externalId: String(al.id ?? ''),
        title: typeof al.title === 'string' ? al.title : 'Unknown Album',
        albumArtist: artist.name as string,
        albumArtistId: `ext:deezer:${externalId}`,
        year: extractYear(typeof al.release_date === 'string' ? al.release_date : null),
        coverHash: null,
        coverUrl: wrapCoverUrl(
          (al.cover_xl as string | undefined) ??
            (al.cover_big as string | undefined) ??
            (al.cover_medium as string | undefined)
        ),
        trackCount: typeof al.nb_tracks === 'number' ? al.nb_tracks : 0,
        totalDurationSec: 0,
        updatedAt: '',
      }));
      return {
        id: `ext:deezer:${externalId}`,
        isExternal: true as const,
        provider: 'deezer' as const,
        externalId,
        name: artist.name,
        bioEn: null,
        bioRu: null,
        bannerUrl: thumbUrl,
        thumbUrl,
        genre: null,
        updatedAt: '',
        coverHash: null,
        albums,
        tracks,
      };
    }

    const res = await this.fetchJson<{ results?: Array<Record<string, unknown>> }>(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(externalId)}&entity=song&limit=25`
    );
    const list = res?.results ?? [];
    const artistRow = list.find((r) => r.wrapperType === 'artist');
    if (!artistRow || typeof artistRow.artistName !== 'string') return null;
    const rawTracks = list
      .filter((r) => r.wrapperType === 'track')
      .map((item) => this.mapItunesTrack(item))
      .filter((x): x is RawExternalTrack => x !== null);
    this.cacheTrackListMetadata(rawTracks);
    const tracks = this.decorateTracks(rawTracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable);
    return {
      id: `ext:itunes:${externalId}`,
      isExternal: true as const,
      provider: 'itunes' as const,
      externalId,
      name: artistRow.artistName,
      bioEn: null,
      bioRu: null,
      bannerUrl: null,
      thumbUrl: null,
      genre: typeof artistRow.primaryGenreName === 'string' ? artistRow.primaryGenreName : null,
      updatedAt: '',
      coverHash: null,
      albums: [],
      tracks,
    };
  }

  async fetchExternalAlbumDetail(provider: DiscoverProvider, externalId: string) {
    if (!EXTERNAL_ID_RE.test(externalId)) return null;
    const caps = await this.getCapabilities();
    if (!caps.enabled) return null;

    if (provider === 'deezer') {
      const al = await this.fetchJson<Record<string, unknown>>(
        `https://api.deezer.com/album/${encodeURIComponent(externalId)}`
      );
      if (!al || al.error || typeof al.title !== 'string') return null;
      const artistObj = (al.artist ?? {}) as Record<string, unknown>;
      const artistName = typeof artistObj.name === 'string' ? artistObj.name : 'Unknown Artist';
      const coverUrl = wrapCoverUrl(
        (al.cover_xl as string | undefined) ??
          (al.cover_big as string | undefined) ??
          (al.cover_medium as string | undefined)
      );
      const tracksWrap = (al.tracks ?? {}) as { data?: Array<Record<string, unknown>> };
      const rawTracks = (tracksWrap.data ?? [])
        .map((t) =>
          this.mapDeezerTrack({
            ...t,
            album: {
              title: al.title,
              cover_xl: al.cover_xl,
              cover_big: al.cover_big,
              cover_medium: al.cover_medium,
            },
          })
        )
        .filter((x): x is RawExternalTrack => x !== null);
      this.cacheTrackListMetadata(rawTracks);
      const tracks = this.decorateTracks(rawTracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable);
      return {
        id: `ext:deezer:${externalId}`,
        isExternal: true as const,
        provider: 'deezer' as const,
        externalId,
        title: al.title,
        albumArtist: artistName,
        albumArtistId: artistObj.id !== undefined ? `ext:deezer:${String(artistObj.id)}` : null,
        year: extractYear(typeof al.release_date === 'string' ? al.release_date : null),
        coverHash: null,
        coverUrl,
        trackCount: tracks.length,
        totalDurationSec: tracks.reduce((sum, t) => sum + t.durationSec, 0),
        updatedAt: '',
        tracks,
      };
    }

    const res = await this.fetchJson<{ results?: Array<Record<string, unknown>> }>(
      `https://itunes.apple.com/lookup?id=${encodeURIComponent(externalId)}&entity=song`
    );
    const list = res?.results ?? [];
    const col = list.find((r) => r.wrapperType === 'collection');
    if (!col || typeof col.collectionName !== 'string') return null;
    const rawTracks = list
      .filter((r) => r.wrapperType === 'track')
      .map((item) => this.mapItunesTrack(item))
      .filter((x): x is RawExternalTrack => x !== null);
    this.cacheTrackListMetadata(rawTracks);
    const tracks = this.decorateTracks(rawTracks, caps.canImport, caps.canFullStream, caps.losslessExternalAvailable);
    return {
      id: `ext:itunes:${externalId}`,
      isExternal: true as const,
      provider: 'itunes' as const,
      externalId,
      title: col.collectionName,
      albumArtist: typeof col.artistName === 'string' ? col.artistName : 'Unknown Artist',
      albumArtistId: col.artistId !== undefined ? `ext:itunes:${String(col.artistId)}` : null,
      year: extractYear(typeof col.releaseDate === 'string' ? col.releaseDate : null),
      coverHash: null,
      coverUrl: wrapCoverUrl(
        upgradeItunesArtwork(typeof col.artworkUrl100 === 'string' ? col.artworkUrl100 : null)
      ),
      trackCount: tracks.length,
      totalDurationSec: tracks.reduce((sum, t) => sum + t.durationSec, 0),
      updatedAt: '',
      tracks,
    };
  }

  private async tryReadCachedFullStream(
    streamCacheDir: string,
    hash: string,
    ttlMs: number
  ): Promise<CachedExternalStream | null> {
    const metaPath = path.join(streamCacheDir, `${hash}${STREAM_CACHE_META_SUFFIX}`);
    try {
      const raw = await fs.promises.readFile(metaPath, 'utf8');
      const meta = JSON.parse(raw) as Partial<CachedStreamMetaFile>;
      if (
        typeof meta.ext !== 'string' ||
        !/^\.[a-z0-9]{1,8}$/.test(meta.ext) ||
        typeof meta.contentType !== 'string' ||
        typeof meta.etag !== 'string' ||
        typeof meta.createdAt !== 'number'
      ) {
        return null;
      }
      if (Date.now() - meta.createdAt >= ttlMs) {
        return null;
      }
      const filePath = path.join(streamCacheDir, `${hash}${meta.ext}`);
      const stat = await fs.promises.stat(filePath);
      if (!stat.isFile() || stat.size <= 0) {
        return null;
      }
      const now = new Date();
      fs.promises.utimes(filePath, now, now).catch(() => {});
      let qualityTier: AudioQualityTier = meta.qualityTier ?? 'lossy';
      let isLossless = meta.isLossless === true;
      if (meta.isLossless === undefined) {
        if (meta.ext.toLowerCase() === '.flac') {
          const v = await verifyAudioFileQuality(filePath);
          isLossless = v.isTrueFlac;
          qualityTier = v.qualityTier;
        } else {
          isLossless = false;
          qualityTier = 'lossy';
        }
      }
      return {
        filePath,
        ext: meta.ext.toLowerCase(),
        contentType: meta.contentType,
        etag: meta.etag,
        sizeBytes: stat.size,
        qualityTier,
        isLossless,
        bitrateKbps: meta.bitrateKbps ?? null,
        sampleRate: meta.sampleRate ?? null,
        bitDepth: meta.bitDepth ?? null,
      };
    } catch {
      return null;
    }
  }

  private async evictDiscoverStreamCache(): Promise<void> {
    const streamCacheDir = path.join(this.config.cacheDir, 'discover-streams');
    const ttlMs = this.config.discoverStreamCacheTtlHours * 60 * 60 * 1000;
    const maxBytes = this.config.discoverStreamCacheMb * 1024 * 1024;
    const now = Date.now();

    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(streamCacheDir, { withFileTypes: true });
    } catch {
      return;
    }

    const audioEntries: Array<{ hash: string; filePath: string; metaPath: string; size: number; mtimeMs: number }> = [];
    let totalBytes = 0;

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('tmp-')) continue;
      if (entry.name.endsWith(STREAM_CACHE_META_SUFFIX)) continue;

      const dotIdx = entry.name.lastIndexOf('.');
      const hash = dotIdx > 0 ? entry.name.slice(0, dotIdx) : entry.name;
      const filePath = path.join(streamCacheDir, entry.name);
      const metaPath = path.join(streamCacheDir, `${hash}${STREAM_CACHE_META_SUFFIX}`);
      try {
        const stat = await fs.promises.stat(filePath);
        let createdAt = stat.mtimeMs;
        try {
          const metaRaw = JSON.parse(await fs.promises.readFile(metaPath, 'utf8')) as Partial<CachedStreamMetaFile>;
          if (typeof metaRaw.createdAt === 'number') createdAt = metaRaw.createdAt;
        } catch {
          // Ignore missing or unreadable metadata sidecar.
        }
        if (now - createdAt >= ttlMs) {
          await fs.promises.rm(filePath, { force: true }).catch(() => {});
          await fs.promises.rm(metaPath, { force: true }).catch(() => {});
          continue;
        }
        totalBytes += stat.size;
        audioEntries.push({ hash, filePath, metaPath, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // Ignore files disappearing concurrently.
      }
    }

    if (totalBytes <= maxBytes) return;
    audioEntries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of audioEntries) {
      if (totalBytes <= maxBytes) break;
      await fs.promises.rm(item.filePath, { force: true }).catch(() => {});
      await fs.promises.rm(item.metaPath, { force: true }).catch(() => {});
      totalBytes -= item.size;
    }
  }

  async resolveOrFetchFullStream(
    provider: DiscoverProvider,
    externalId: string,
    opts?: { requireFlac?: boolean }
  ): Promise<CachedExternalStream | null> {
    if (!EXTERNAL_ID_RE.test(externalId)) return null;
    const settings = getServerSettings(this.db, this.config);
    if (!settings.discoverEnabled) return null;

    const requireFlac = Boolean(opts?.requireFlac);
    const key = `${provider}:${externalId}`;
    const hash = sha256Hex(key);
    const streamCacheDir = path.join(this.config.cacheDir, 'discover-streams');
    const ttlMs = this.config.discoverStreamCacheTtlHours * 60 * 60 * 1000;

    const cached = await this.tryReadCachedFullStream(streamCacheDir, hash, ttlMs);
    if (cached && (!requireFlac || cached.isLossless)) {
      return cached;
    }

    const losslessProvider = this.getLosslessProvider();
    const { ytDlp, ffmpeg } = await this.detectBinaries();
    if (requireFlac && !losslessProvider) return null;
    if (!losslessProvider && !ytDlp) return null;

    const flightKey = `${key}:${requireFlac ? 'flac' : 'any'}`;
    return this.streamFlight.run(flightKey, async () => {
      const rechecked = await this.tryReadCachedFullStream(streamCacheDir, hash, ttlMs);
      if (rechecked && (!requireFlac || rechecked.isLossless)) {
        return rechecked;
      }

      const meta = await this.resolveTrackMetadata(provider, externalId);
      if (!meta || !meta.title || !meta.artist) return null;

      await fs.promises.mkdir(streamCacheDir, { recursive: true });

      const saveStreamFile = async (
        producedPath: string,
        ext: string,
        contentType: string,
        qualityTier: AudioQualityTier,
        isLossless: boolean,
        bitrateKbps: number | null,
        sampleRate: number | null,
        bitDepth: number | null
      ): Promise<CachedExternalStream> => {
        const stat = await fs.promises.stat(producedPath);
        const finalPath = path.join(streamCacheDir, `${hash}${ext}`);
        const metaPath = path.join(streamCacheDir, `${hash}${STREAM_CACHE_META_SUFFIX}`);
        const etag = `"disc-full-${hash}-${stat.size}"`;
        const metaPayload: CachedStreamMetaFile = {
          ext,
          contentType,
          etag,
          createdAt: Date.now(),
          qualityTier,
          isLossless,
          bitrateKbps,
          sampleRate,
          bitDepth,
        };
        await fs.promises.rename(producedPath, finalPath);
        const tmpMetaPath = `${metaPath}.${generateId()}.tmp`;
        await fs.promises.writeFile(tmpMetaPath, JSON.stringify(metaPayload));
        await fs.promises.rename(tmpMetaPath, metaPath);
        this.evictDiscoverStreamCache().catch(() => {});
        return {
          filePath: finalPath,
          ext,
          contentType,
          etag,
          sizeBytes: stat.size,
          qualityTier,
          isLossless,
          bitrateKbps,
          sampleRate,
          bitDepth,
        };
      };

      // Priority 1: configured true-lossless provider (e.g. slskd). Verify fLaC magic header + codec.
      if (losslessProvider) {
        const tmpFlac = path.join(streamCacheDir, `tmp-${hash}-${generateId()}.flac`);
        try {
          const candidates = await losslessProvider.searchFlac(
            `${meta.artist} ${meta.title}`,
            8,
            meta.durationSec
          );
          for (const candidate of candidates.slice(0, 3)) {
            const fetched = await losslessProvider.fetchFlac(candidate, tmpFlac);
            if (!fetched) continue;
            const verification = await verifyAudioFileQuality(fetched.filePath);
            if (!verification.isTrueFlac) {
              await fs.promises.rm(fetched.filePath, { force: true }).catch(() => {});
              continue;
            }
            return await saveStreamFile(
              fetched.filePath,
              '.flac',
              'audio/flac',
              'lossless',
              true,
              verification.bitrateKbps,
              verification.sampleRate,
              verification.bitDepth
            );
          }
        } catch (err) {
          console.warn(`Lossless fetch failed for ${key}:`, (err as Error).message);
        } finally {
          await fs.promises.rm(tmpFlac, { force: true }).catch(() => {});
        }
      }

      // Strict FLAC mode: NEVER fall back to lossy yt-dlp / YouTube audio.
      if (requireFlac) {
        return null;
      }

      if (!ytDlp) return null;

      const tmpPrefix = `tmp-${hash}-${generateId()}`;
      const cleanupTemps = async () => {
        try {
          const files = await fs.promises.readdir(streamCacheDir);
          await Promise.all(
            files
              .filter((f) => f.startsWith(`${tmpPrefix}.`))
              .map((f) => fs.promises.rm(path.join(streamCacheDir, f), { force: true }).catch(() => {}))
          );
        } catch {
          // Ignore cleanup errors.
        }
      };

      try {
        const outTemplate = path.join(streamCacheDir, `${tmpPrefix}.%(ext)s`);
        const args = [
          ...this.buildYtDlpBaseArgs(ffmpeg),
          '-f',
          'bestaudio[ext=m4a]/bestaudio',
        ];
        if (ffmpeg) {
          args.push('--extract-audio', '--audio-format', 'm4a', '--audio-quality', '0');
        }
        args.push('-o', outTemplate, `ytsearch1:${meta.artist} - ${meta.title}`);

        await this.execFileFn(ytDlp, args, { timeout: 60_000, windowsHide: true });

        const files = await fs.promises.readdir(streamCacheDir);
        const produced = files.find(
          (f) => f.startsWith(`${tmpPrefix}.`) && !f.endsWith('.part') && !f.endsWith('.ytdl')
        );
        if (!produced) {
          await cleanupTemps();
          return null;
        }

        const producedPath = path.join(streamCacheDir, produced);
        const stat = await fs.promises.stat(producedPath);
        if (!stat.isFile() || stat.size <= 0) {
          await cleanupTemps();
          return null;
        }

        const ext = path.extname(produced).toLowerCase() || '.m4a';
        const contentType = AUDIO_MIME_BY_EXT[ext] ?? 'audio/mp4';
        const verification = await verifyAudioFileQuality(producedPath);
        const isTrueLossless = verification.isTrueFlac && ext === '.flac';
        const stream = await saveStreamFile(
          producedPath,
          ext,
          contentType,
          isTrueLossless ? 'lossless' : 'lossy',
          isTrueLossless,
          verification.bitrateKbps,
          verification.sampleRate,
          verification.bitDepth
        );
        await cleanupTemps();
        return stream;
      } catch (err) {
        await cleanupTemps();
        console.warn(`Full stream fetch failed for ${key}:`, (err as Error).message);
        return null;
      }
    });
  }

  async resolveFreshPreviewUrl(
    provider: DiscoverProvider,
    externalId: string
  ): Promise<{ audioUrl: string; coverUrl: string | null; title: string; artist: string; album: string; kind: 'full' | 'preview' } | null> {
    if (!EXTERNAL_ID_RE.test(externalId)) return null;

    if (provider === 'deezer') {
      const data = await this.fetchJson<{
        title?: string;
        preview?: string;
        artist?: { name?: string };
        album?: { title?: string; cover_xl?: string; cover_big?: string };
        error?: unknown;
      }>(`https://api.deezer.com/track/${encodeURIComponent(externalId)}`);
      if (!data || data.error || !data.preview) return null;
      const result = {
        audioUrl: data.preview,
        coverUrl: data.album?.cover_xl ?? data.album?.cover_big ?? null,
        title: data.title ?? 'Unknown Title',
        artist: data.artist?.name ?? 'Unknown Artist',
        album: data.album?.title ?? '',
        kind: 'preview' as const,
      };
      this.cacheTrackMetadata(provider, externalId, {
        title: result.title,
        artist: result.artist,
        album: result.album,
        coverUrl: result.coverUrl,
        previewUrl: result.audioUrl,
      });
      return result;
    }

    const data = await this.fetchJson<{
      results?: Array<{
        trackName?: string;
        artistName?: string;
        collectionName?: string;
        artworkUrl100?: string;
        previewUrl?: string;
      }>;
    }>(`https://itunes.apple.com/lookup?id=${encodeURIComponent(externalId)}`);
    const hit = data?.results?.[0];
    if (!hit?.previewUrl) return null;
    const result = {
      audioUrl: hit.previewUrl,
      coverUrl: upgradeItunesArtwork(hit.artworkUrl100),
      title: hit.trackName ?? 'Unknown Title',
      artist: hit.artistName ?? 'Unknown Artist',
      album: hit.collectionName ?? '',
      kind: 'preview' as const,
    };
    this.cacheTrackMetadata(provider, externalId, {
      title: result.title,
      artist: result.artist,
      album: result.album,
      coverUrl: result.coverUrl,
      previewUrl: result.audioUrl,
    });
    return result;
  }

  async fetchAndCacheCover(rawUrl: string): Promise<{ filePath: string; contentType: string; etag: string }> {
    const validated = await validateSafeExternalUrl(rawUrl, 'image');
    const hash = sha256Hex(validated.toString());
    const cacheDir = path.join(this.config.cacheDir, 'discover-covers');
    const imgPath = path.join(cacheDir, `${hash}.img`);
    const metaPath = path.join(cacheDir, `${hash}.meta`);

    try {
      const [stat, metaRaw] = await Promise.all([
        fs.promises.stat(imgPath),
        fs.promises.readFile(metaPath, 'utf8'),
      ]);
      if (stat.isFile() && stat.size > 0) {
        const meta = JSON.parse(metaRaw) as { contentType?: string };
        return {
          filePath: imgPath,
          contentType: meta.contentType || 'image/jpeg',
          etag: `"disc-${hash}"`,
        };
      }
    } catch {
      // Cache miss; fetch below.
    }

    const res = await safeAllowlistedFetch(validated.toString(), 'image', {
      headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
      signal: AbortSignal.timeout(this.config.upstreamTimeoutMs),
    });
    if (!res.ok) throw new Error(`UPSTREAM_${res.status}`);

    const rawCt = (res.headers.get('content-type') || '').split(';')[0]?.trim().toLowerCase() ?? '';
    if (!rawCt.startsWith('image/') || rawCt === 'image/svg+xml') {
      throw new Error('INVALID_IMAGE_CONTENT_TYPE');
    }

    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > 5 * 1024 * 1024) {
      throw new Error('IMAGE_SIZE_OUT_OF_BOUNDS');
    }

    await fs.promises.mkdir(cacheDir, { recursive: true });
    const tmpImg = `${imgPath}.${generateId()}.tmp`;
    await fs.promises.writeFile(tmpImg, Buffer.from(arrayBuf));
    await fs.promises.rename(tmpImg, imgPath);
    await fs.promises.writeFile(metaPath, JSON.stringify({ contentType: rawCt }));

    return { filePath: imgPath, contentType: rawCt, etag: `"disc-${hash}"` };
  }

  private async writeRetaggedCopy(
    sourcePath: string,
    destPath: string,
    meta: { title: string; artist: string; album?: string; coverUrl?: string | null },
    ffmpeg: string | null
  ): Promise<void> {
    const ext = path.extname(destPath) || '.m4a';
    const tmpOut = `${destPath}.${generateId()}.tmp${ext}`;
    try {
      await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
      if (ffmpeg) {
        let coverFile: string | null = null;
        const rawCoverUrl = unwrapCoverUrl(meta.coverUrl);
        if (rawCoverUrl) {
          try {
            const cachedCover = await this.fetchAndCacheCover(rawCoverUrl);
            coverFile = cachedCover.filePath;
          } catch {
            coverFile = null;
          }
        }

        const runRetag = async (withCover: boolean) => {
          const ffArgs = ['-y', '-i', sourcePath];
          if (withCover && coverFile) {
            ffArgs.push(
              '-i',
              coverFile,
              '-map',
              '0:a',
              '-map',
              '1:v',
              '-c:a',
              'copy',
              '-c:v',
              'mjpeg',
              '-disposition:v',
              'attached_pic'
            );
          } else {
            ffArgs.push('-c:a', 'copy');
          }
          ffArgs.push('-metadata', `title=${meta.title}`, '-metadata', `artist=${meta.artist}`);
          if (meta.album) ffArgs.push('-metadata', `album=${meta.album}`);
          ffArgs.push(tmpOut);
          await this.execFileFn(ffmpeg, ffArgs, { timeout: 30_000, windowsHide: true });
          const stat = await fs.promises.stat(tmpOut);
          return stat.isFile() && stat.size > 0;
        };

        let ok = false;
        try {
          if (coverFile) {
            ok = await runRetag(true);
          }
        } catch {
          ok = false;
        }
        if (!ok) {
          await fs.promises.rm(tmpOut, { force: true }).catch(() => {});
          try {
            ok = await runRetag(false);
          } catch {
            ok = false;
          }
        }
        if (ok) {
          await fs.promises.rename(tmpOut, destPath);
          return;
        }
      }

      await fs.promises.copyFile(sourcePath, tmpOut);
      await fs.promises.rename(tmpOut, destPath);
    } finally {
      await fs.promises.rm(tmpOut, { force: true }).catch(() => {});
    }
  }

  private async persistCachedStreamToLibrary(
    userId: string,
    provider: DiscoverProvider,
    externalId: string,
    stream: CachedExternalStream,
    metaHint?: { title?: string; artist?: string; album?: string; coverUrl?: string },
    existingJobId?: string
  ): Promise<string | null> {
    const flightKey = `${provider}:${externalId}`;
    return this.ingestFlight.run(flightKey, async () => {
      const existingLocal = await this.findLocalTrackForExternal(provider, externalId, metaHint);
      if (existingLocal && (!stream.isLossless || existingLocal.isLossless)) {
        if (existingJobId) {
          this.updateImportJob(existingJobId, {
            status: 'completed',
            progress: 1,
            mode: 'full',
            localTrackId: existingLocal.trackId,
            finishedAt: new Date().toISOString(),
          });
        }
        return existingLocal.trackId;
      }

      const importRoot = resolveImportRoot(this.db, this.config);
      if (!importRoot) {
        if (existingJobId) {
          this.updateImportJob(existingJobId, {
            status: 'failed',
            error: 'No enabled library root configured for imports.',
            finishedAt: new Date().toISOString(),
          });
        }
        return null;
      }

      let meta = await this.resolveTrackMetadata(provider, externalId);
      const title = metaHint?.title?.trim() || meta?.title || externalId;
      const artist = metaHint?.artist?.trim() || meta?.artist || 'Unknown Artist';
      const album = metaHint?.album?.trim() || meta?.album || '';
      const coverUrl = metaHint?.coverUrl || meta?.coverUrl || null;

      let jobId = existingJobId;
      if (!jobId) {
        jobId = generateId();
        const nowIso = new Date().toISOString();
        this.db
          .prepare(`
            INSERT INTO import_jobs (
              id, user_id, provider, external_id, title, artist, album, cover_url,
              status, progress, mode, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', 0.5, 'full', ?, ?)
          `)
          .run(jobId, userId, provider, externalId, title, artist, album || null, coverUrl, nowIso, nowIso);
      } else {
        this.updateImportJob(jobId, { status: 'running', progress: 0.5, mode: 'full' });
      }

      try {
        const rootReal = await fs.promises.realpath(importRoot.path);
        const safeArtist = sanitizePathSegment(artist, 'Unknown Artist', 80);
        const safeTitle = sanitizePathSegment(title, 'Track', 100);
        const destDir = path.join(rootReal, 'Imports', safeArtist);
        const resolvedDestDir = path.resolve(destDir);
        if (!resolvedDestDir.startsWith(rootReal + path.sep)) {
          throw new Error('Import destination escaped library root');
        }

        const ext = stream.ext || path.extname(stream.filePath).toLowerCase() || '.m4a';
        let finalPath = path.join(resolvedDestDir, `${safeTitle}${ext}`);
        if (fs.existsSync(finalPath)) {
          const relExisting = path.relative(rootReal, finalPath).split(path.sep).join('/');
          const existingRow = this.db
            .prepare('SELECT id FROM tracks WHERE root_id = ? AND rel_path = ? AND is_available = 1')
            .get(importRoot.id, relExisting) as { id: string } | undefined;
          if (existingRow) {
            this.linkExternalToLocalTrack(provider, externalId, existingRow.id, stream.qualityTier, stream.isLossless);
            this.updateImportJob(jobId, {
              status: 'completed',
              progress: 1,
              mode: 'full',
              localTrackId: existingRow.id,
              finishedAt: new Date().toISOString(),
            });
            return existingRow.id;
          }
          finalPath = path.join(resolvedDestDir, `${safeTitle} [${externalId.slice(0, 12)}]${ext}`);
        }

        const { ffmpeg } = await this.detectBinaries();
        await this.writeRetaggedCopy(stream.filePath, finalPath, { title, artist, album, coverUrl }, ffmpeg);

        this.updateImportJob(jobId, { progress: 0.85 });
        const trackId = await this.scanner.indexSingleFile(importRoot.id, finalPath, {
          title,
          artist,
          album: album || undefined,
        });
        if (!trackId) {
          throw new Error('Failed to index persisted audio file');
        }

        this.linkExternalToLocalTrack(provider, externalId, trackId, stream.qualityTier, stream.isLossless);
        this.updateImportJob(jobId, {
          status: 'completed',
          progress: 1,
          mode: 'full',
          localTrackId: trackId,
          finishedAt: new Date().toISOString(),
        });
        return trackId;
      } catch (err) {
        this.updateImportJob(jobId, {
          status: 'failed',
          error: (err as Error).message || 'Auto-persist failed',
          finishedAt: new Date().toISOString(),
        });
        throw err;
      }
    });
  }

  enqueueAutoPersist(
    userId: string,
    provider: DiscoverProvider,
    externalId: string,
    stream: CachedExternalStream,
    metaHint?: { title?: string; artist?: string; album?: string; coverUrl?: string }
  ): 'queued' | 'skipped' {
    const settings = getServerSettings(this.db, this.config);
    if (!settings.autoPersistStreams) return 'skipped';
    if (!resolveImportRoot(this.db, this.config)) return 'skipped';
    this.persistCachedStreamToLibrary(userId, provider, externalId, stream, metaHint).catch((err) => {
      console.warn(`Background auto-persist failed for ${provider}:${externalId}:`, (err as Error).message);
    });
    return 'queued';
  }

  async resolveExternalToLocalTrack(
    userId: string,
    payload: {
      provider: DiscoverProvider;
      externalId: string;
      title?: string;
      artist?: string;
      album?: string;
      coverUrl?: string;
      requireFlac?: boolean;
    }
  ): Promise<
    | { ok: true; localTrackId: string; existed: boolean; quality: 'flac' | 'lossy' | 'preview' }
    | { ok: false; code: 'NOT_FOUND' | 'LOSSLESS_SOURCE_UNAVAILABLE' | 'IMPORTER_UNAVAILABLE' | 'IMPORT_ROOT_UNCONFIGURED'; message: string }
  > {
    const existing = await this.findLocalTrackForExternal(payload.provider, payload.externalId, payload);
    if (existing && (!payload.requireFlac || existing.isLossless)) {
      return {
        ok: true,
        localTrackId: existing.trackId,
        existed: true,
        quality: existing.isLossless ? 'flac' : 'lossy',
      };
    }

    const importRoot = resolveImportRoot(this.db, this.config);
    if (!importRoot) {
      return {
        ok: false,
        code: 'IMPORT_ROOT_UNCONFIGURED',
        message: 'No enabled library root is configured for persisting tracks.',
      };
    }

    const lossless = this.getLosslessProvider();
    const { ytDlp } = await this.detectBinaries();
    if (payload.requireFlac && !lossless) {
      return {
        ok: false,
        code: 'LOSSLESS_SOURCE_UNAVAILABLE',
        message: 'Strict FLAC mode is active, but no lossless external source is configured.',
      };
    }
    if (!lossless && !ytDlp) {
      return {
        ok: false,
        code: 'IMPORTER_UNAVAILABLE',
        message: 'Full-length stream fetcher is not available on this server.',
      };
    }

    const cachedStream = await this.resolveOrFetchFullStream(payload.provider, payload.externalId, {
      requireFlac: payload.requireFlac,
    });
    if (!cachedStream) {
      return {
        ok: false,
        code: payload.requireFlac ? 'LOSSLESS_SOURCE_UNAVAILABLE' : 'NOT_FOUND',
        message: payload.requireFlac
          ? 'No verified lossless FLAC source found for this track.'
          : 'Could not resolve a full-length audio stream for this track.',
      };
    }

    const localTrackId = await this.persistCachedStreamToLibrary(
      userId,
      payload.provider,
      payload.externalId,
      cachedStream,
      payload
    );
    if (!localTrackId) {
      return {
        ok: false,
        code: 'NOT_FOUND',
        message: 'Track could not be persisted into the library.',
      };
    }

    return {
      ok: true,
      localTrackId,
      existed: false,
      quality: cachedStream.isLossless ? 'flac' : 'lossy',
    };
  }

  enqueueImport(
    userId: string,
    payload: {
      provider: DiscoverProvider;
      externalId: string;
      title: string;
      artist: string;
      album?: string;
      coverUrl?: string;
      allowPreviewFallback?: boolean;
    }
  ): ImportJobRow {
    const id = generateId();
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO import_jobs (
          id, user_id, provider, external_id, title, artist, album, cover_url,
          status, progress, mode, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, 'none', ?, ?)
      `)
      .run(
        id,
        userId,
        payload.provider,
        payload.externalId,
        payload.title,
        payload.artist,
        payload.album ?? null,
        payload.coverUrl ?? null,
        nowIso,
        nowIso
      );

    void this.runImportJob(id, userId, payload);
    return this.db.prepare('SELECT * FROM import_jobs WHERE id = ?').get(id) as ImportJobRow;
  }

  cancelAndDeleteImport(jobId: string, userId: string, isAdmin: boolean): 'deleted' | 'not_found' | 'forbidden' {
    const row = this.db
      .prepare('SELECT id, user_id, status FROM import_jobs WHERE id = ?')
      .get(jobId) as { id: string; user_id: string; status: string } | undefined;
    if (!row) return 'not_found';
    if (!isAdmin && row.user_id !== userId) return 'forbidden';

    this.cancelledImportIds.add(jobId);
    this.db.prepare('DELETE FROM import_jobs WHERE id = ?').run(jobId);
    return 'deleted';
  }

  private updateImportJob(
    id: string,
    fields: Partial<{
      status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
      progress: number;
      mode: 'full' | 'preview' | 'none';
      error: string | null;
      localTrackId: string | null;
      finishedAt: string | null;
    }>
  ): boolean {
    if (this.cancelledImportIds.has(id)) return false;
    const exists = this.db.prepare('SELECT id FROM import_jobs WHERE id = ?').get(id);
    if (!exists) return false;
    const nowIso = new Date().toISOString();
    const sets: string[] = ['updated_at = ?'];
    const params: unknown[] = [nowIso];
    if (fields.status !== undefined) {
      sets.push('status = ?');
      params.push(fields.status);
    }
    if (fields.progress !== undefined) {
      sets.push('progress = ?');
      params.push(fields.progress);
    }
    if (fields.mode !== undefined) {
      sets.push('mode = ?');
      params.push(fields.mode);
    }
    if (fields.error !== undefined) {
      sets.push('error = ?');
      params.push(fields.error);
    }
    if (fields.localTrackId !== undefined) {
      sets.push('local_track_id = ?');
      params.push(fields.localTrackId);
    }
    if (fields.finishedAt !== undefined) {
      sets.push('finished_at = ?');
      params.push(fields.finishedAt);
    }
    params.push(id);
    this.db.prepare(`UPDATE import_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    return true;
  }

  private async runImportJob(
    jobId: string,
    userId: string,
    payload: {
      provider: DiscoverProvider;
      externalId: string;
      title: string;
      artist: string;
      album?: string;
      coverUrl?: string;
      allowPreviewFallback?: boolean;
    }
  ): Promise<void> {
    const tempFiles: string[] = [];
    const cleanup = () => {
      for (const f of tempFiles) {
        fs.promises.rm(f, { force: true }).catch(() => {});
      }
      this.cancelledImportIds.delete(jobId);
    };

    let importRootPath: string | null = null;
    try {
      if (!this.updateImportJob(jobId, { status: 'running', progress: 0.1 })) {
        return;
      }

      const settings = getServerSettings(this.db, this.config);
      const importRoot = resolveImportRoot(this.db, this.config);
      if (!importRoot) {
        this.updateImportJob(jobId, {
          status: 'failed',
          error: 'No enabled library root configured for imports.',
          finishedAt: new Date().toISOString(),
        });
        return;
      }
      importRootPath = importRoot.path;

      // Reuse already-cached full stream file (e.g. from playback) to avoid double downloading.
      const keyHash = sha256Hex(`${payload.provider}:${payload.externalId}`);
      const streamCacheDir = path.join(this.config.cacheDir, 'discover-streams');
      const ttlMs = this.config.discoverStreamCacheTtlHours * 60 * 60 * 1000;
      const cachedFull = await this.tryReadCachedFullStream(streamCacheDir, keyHash, ttlMs);
      if (cachedFull) {
        await this.persistCachedStreamToLibrary(
          userId,
          payload.provider,
          payload.externalId,
          cachedFull,
          payload,
          jobId
        );
        return;
      }

      const rootReal = await fs.promises.realpath(importRoot.path);
      const safeArtist = sanitizePathSegment(payload.artist, 'Unknown Artist', 80);
      const safeTitle = sanitizePathSegment(payload.title, 'Track', 100);
      const destDir = path.join(rootReal, 'Imports', safeArtist);
      const resolvedDestDir = path.resolve(destDir);
      if (!resolvedDestDir.startsWith(rootReal + path.sep)) {
        throw new Error('Import destination escaped library root');
      }

      const { ytDlp, ffmpeg } = await this.detectBinaries();
      let finalPath: string | null = null;
      let mode: 'full' | 'preview' = 'full';

      if (ytDlp) {
        await fs.promises.mkdir(resolvedDestDir, { recursive: true });
        const outTemplate = path.join(resolvedDestDir, `${safeTitle}.%(ext)s`);
        this.updateImportJob(jobId, { mode: 'full', progress: 0.25 });
        const args = [
          ...this.buildYtDlpBaseArgs(ffmpeg),
          '--extract-audio',
          '--audio-format',
          'mp3',
          '--audio-quality',
          '0',
          '--add-metadata',
          '-o',
          outTemplate,
          `ytsearch1:${payload.artist} - ${payload.title}`,
        ];
        await this.execFileFn(ytDlp, args, { timeout: 180_000, windowsHide: true });
        const expectedMp3 = path.join(resolvedDestDir, `${safeTitle}.mp3`);
        if (fs.existsSync(expectedMp3)) {
          finalPath = expectedMp3;
        } else {
          const dirFiles = await fs.promises.readdir(resolvedDestDir);
          const hit = dirFiles.find((f) => f.startsWith(`${safeTitle}.`));
          if (hit) finalPath = path.join(resolvedDestDir, hit);
        }
        if (finalPath && ffmpeg) {
          try {
            let coverFile: string | null = null;
            const rawCoverUrl = unwrapCoverUrl(payload.coverUrl);
            if (rawCoverUrl) {
              try {
                const cachedCover = await this.fetchAndCacheCover(rawCoverUrl);
                coverFile = cachedCover.filePath;
              } catch {
                coverFile = null;
              }
            }
            const ext = path.extname(finalPath) || '.mp3';
            const retaggedTmp = path.join(resolvedDestDir, `${safeTitle}.${generateId()}.retag${ext}`);
            tempFiles.push(retaggedTmp);
            const ffArgs = ['-y', '-i', finalPath];
            if (coverFile) {
              ffArgs.push(
                '-i',
                coverFile,
                '-map',
                '0:a',
                '-map',
                '1:v',
                '-c:a',
                'copy',
                '-c:v',
                'mjpeg',
                '-disposition:v',
                'attached_pic'
              );
            } else {
              ffArgs.push('-c:a', 'copy');
            }
            ffArgs.push('-metadata', `title=${payload.title}`, '-metadata', `artist=${payload.artist}`);
            if (payload.album) {
              ffArgs.push('-metadata', `album=${payload.album}`);
            }
            ffArgs.push(retaggedTmp);
            await this.execFileFn(ffmpeg, ffArgs, { timeout: 30_000, windowsHide: true });
            if (fs.existsSync(retaggedTmp)) {
              const retagStat = await fs.promises.stat(retaggedTmp);
              if (retagStat.size > 0) {
                await fs.promises.rename(retaggedTmp, finalPath);
              }
            }
          } catch {
            // Keep original yt-dlp output if metadata re-tagging fails.
          }
        }
        mode = 'full';
      } else if (payload.allowPreviewFallback && settings.allowPreviewImport) {
        mode = 'preview';
        this.updateImportJob(jobId, { mode: 'preview', progress: 0.25 });
        const resolved = await this.resolveFreshPreviewUrl(payload.provider, payload.externalId);
        if (!resolved) {
          this.updateImportJob(jobId, {
            status: 'failed',
            error: 'Preview URL could not be resolved from upstream provider.',
            finishedAt: new Date().toISOString(),
          });
          return;
        }

        const audioRes = await safeAllowlistedFetch(resolved.audioUrl, 'audio', {
          headers: { 'User-Agent': 'MWL-Streaming-Server/2.0' },
          signal: AbortSignal.timeout(30_000),
        });
        if (!audioRes.ok || !audioRes.body) {
          this.updateImportJob(jobId, {
            status: 'failed',
            error: `Upstream preview download failed (HTTP ${audioRes.status}).`,
            finishedAt: new Date().toISOString(),
          });
          return;
        }

        const ext = payload.provider === 'itunes' ? '.m4a' : '.mp3';
        const tmpDir = path.join(this.config.cacheDir, 'tmp-imports');
        await fs.promises.mkdir(tmpDir, { recursive: true });
        const rawTmp = path.join(tmpDir, `${jobId}${ext}`);
        tempFiles.push(rawTmp);

        const outStream = fs.createWriteStream(rawTmp);
        const reader = Readable.fromWeb(audioRes.body as unknown as import('stream/web').ReadableStream);
        await new Promise<void>((resolve, reject) => {
          reader.on('error', reject);
          outStream.on('error', reject);
          outStream.on('finish', resolve);
          reader.pipe(outStream);
        });

        if (this.cancelledImportIds.has(jobId)) return;
        this.updateImportJob(jobId, { progress: 0.65 });

        await fs.promises.mkdir(resolvedDestDir, { recursive: true });
        const destFileName = `${safeTitle} (Preview)${ext}`;
        const destPath = path.join(resolvedDestDir, destFileName);
        if (!path.resolve(destPath).startsWith(rootReal + path.sep)) {
          throw new Error('Preview destination escaped library root');
        }

        let taggedWithFfmpeg = false;
        if (ffmpeg) {
          try {
            const ffArgs = [
              '-y',
              '-i',
              rawTmp,
              '-c',
              'copy',
              '-metadata',
              `title=${payload.title} (Preview)`,
              '-metadata',
              `artist=${payload.artist}`,
            ];
            if (payload.album || resolved.album) {
              ffArgs.push('-metadata', `album=${payload.album || resolved.album}`);
            }
            ffArgs.push(destPath);
            await this.execFileFn(ffmpeg, ffArgs, { timeout: 30_000, windowsHide: true });
            taggedWithFfmpeg = true;
          } catch {
            taggedWithFfmpeg = false;
          }
        }
        if (!taggedWithFfmpeg) {
          await fs.promises.copyFile(rawTmp, destPath);
        }
        finalPath = destPath;
      } else {
        this.updateImportJob(jobId, {
          status: 'failed',
          mode: 'none',
          error:
            'Full-length importer (yt-dlp) is not installed on this server. Configure YT_DLP_PATH in server settings, enable preview fallback (30s clips) in both settings and request, or use Admin Upload.',
          finishedAt: new Date().toISOString(),
        });
        return;
      }

      if (!finalPath || !fs.existsSync(finalPath)) {
        this.updateImportJob(jobId, {
          status: 'failed',
          error: 'Import finished without producing an audio file.',
          finishedAt: new Date().toISOString(),
        });
        return;
      }

      if (this.cancelledImportIds.has(jobId)) {
        await fs.promises.rm(finalPath, { force: true }).catch(() => {});
        return;
      }

      this.updateImportJob(jobId, { progress: 0.85, mode });

      const trackId = await this.scanner.indexSingleFile(importRoot.id, finalPath, {
        title: mode === 'preview' ? `${payload.title} (Preview)` : payload.title,
        artist: payload.artist,
        album: payload.album,
      });

      if (trackId && mode === 'full') {
        const quality = await verifyAudioFileQuality(finalPath);
        this.linkExternalToLocalTrack(
          payload.provider,
          payload.externalId,
          trackId,
          quality.isTrueFlac ? 'lossless' : 'lossy',
          quality.isTrueFlac
        );
      }

      this.updateImportJob(jobId, {
        status: 'completed',
        progress: 1,
        mode,
        localTrackId: trackId,
        finishedAt: new Date().toISOString(),
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      let errorMsg = (err as Error).message || 'Import failed';
      if (code === 'EROFS' || code === 'EACCES' || code === 'EPERM') {
        const targetLabel = importRootPath ?? 'the configured import root';
        errorMsg = `Import root "${targetLabel}" is read-only or lacks write permissions (${code}). Mount a writable volume and configure IMPORT_ROOT.`;
      }
      this.updateImportJob(jobId, {
        status: 'failed',
        error: errorMsg,
        finishedAt: new Date().toISOString(),
      });
    } finally {
      cleanup();
    }
  }
}

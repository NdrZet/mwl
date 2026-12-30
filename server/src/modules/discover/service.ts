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
import { AUDIO_MIME_BY_EXT, sanitizePathSegment } from '../../utils/paths';
import { getServerSettings, resolveImportRoot } from '../../utils/settings';
import { LibraryScanner } from '../admin/scanner';

const execFileAsync = promisify(execFile);

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: { timeout?: number; windowsHide?: boolean }
) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

export interface CachedExternalStream {
  filePath: string;
  contentType: string;
  etag: string;
  sizeBytes: number;
}

interface CachedTrackMetadata {
  title: string;
  artist: string;
  album: string;
  coverUrl: string | null;
  previewUrl: string | null;
}

interface CachedStreamMetaFile {
  ext: string;
  contentType: string;
  etag: string;
  createdAt: number;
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

function buildLocalTrackIndex(db: SqliteDb): Map<string, string> {
  const rows = db
    .prepare('SELECT id, title, artist_name FROM tracks WHERE is_available = 1')
    .all() as Array<{ id: string; title: string; artist_name: string }>;
  const map = new Map<string, string>();
  for (const r of rows) {
    const key = `${normalizeKey(r.title)}::${normalizeKey(r.artist_name)}`;
    if (!map.has(key)) map.set(key, r.id);
    // Also index by first artist segment for collab tags.
    const primary = r.artist_name.split(/[,;/]|feat\.?|ft\.?/i)[0]?.trim();
    if (primary) {
      const pKey = `${normalizeKey(r.title)}::${normalizeKey(primary)}`;
      if (!map.has(pKey)) map.set(pKey, r.id);
    }
  }
  return map;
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
  private binaryCache: { checkedAt: number; ytDlp: string | null; ffmpeg: string | null; ytDlpKey: string } | null = null;
  private readonly execFileFn: ExecFileRunner;

  constructor(
    private readonly config: AppConfig,
    private readonly db: SqliteDb,
    private readonly scanner: LibraryScanner,
    execFileFn?: ExecFileRunner
  ) {
    this.execFileFn = execFileFn ?? ((file, args, options) => execFileAsync(file, args, options));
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
    const importerAvailable = Boolean(ytDlp);
    const importRootConfigured = Boolean(importRoot);
    const canImport =
      importRootConfigured && (importerAvailable || settings.allowPreviewImport);

    return {
      enabled: settings.discoverEnabled,
      providers: ['deezer', 'itunes'],
      canFullStream: settings.discoverEnabled && importerAvailable,
      canPreviewStream: settings.discoverEnabled,
      canImport,
      importerAvailable,
      importRootConfigured,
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

  private cacheTrackListMetadata(
    tracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>>
  ): void {
    for (const t of tracks) {
      this.cacheTrackMetadata(t.provider, t.externalId, {
        title: t.title,
        artist: t.artistName || t.artist,
        album: t.albumTitle || t.album,
        coverUrl: unwrapCoverUrl(t.coverUrl),
        previewUrl: null,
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
    rawTracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>>,
    canImport: boolean,
    canFullStream = false
  ): ExternalTrackDto[] {
    const localIdx = buildLocalTrackIndex(this.db);
    return rawTracks.map((t) => {
      const key = `${normalizeKey(t.title)}::${normalizeKey(t.artistName)}`;
      const localTrackId = localIdx.get(key) ?? null;
      return {
        ...t,
        isPreview: !canFullStream,
        canImport,
        inLibrary: localTrackId !== null,
        localTrackId,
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

  private mapDeezerTrack(item: Record<string, unknown>): Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'> | null {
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

  private mapItunesTrack(item: Record<string, unknown>): Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'> | null {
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
      tracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>>;
      artists: Array<Omit<ExternalArtistDto, 'inLibrary' | 'localArtistId'>>;
      albums: ExternalAlbumDto[];
    }>(cacheKey);

    if (cached) {
      this.cacheTrackListMetadata(cached.tracks);
      return {
        tracks: this.decorateTracks(cached.tracks, caps.canImport, caps.canFullStream),
        artists: this.decorateArtists(cached.artists),
        albums: cached.albums,
      };
    }

    const rawTracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>> = [];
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
      tracks: this.decorateTracks(rawTracks, caps.canImport, caps.canFullStream),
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
      tracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>>;
    }>(cacheKey);
    if (cached) {
      this.cacheTrackListMetadata(cached.tracks);
      return {
        provider: cached.provider,
        tracks: this.decorateTracks(cached.tracks, caps.canImport, caps.canFullStream),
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
          return { provider: 'deezer', tracks: this.decorateTracks(tracks, caps.canImport, caps.canFullStream) };
        }
      } else {
        const res = await this.fetchJson<{
          feed?: { entry?: Array<Record<string, unknown>> };
        }>(`https://itunes.apple.com/us/rss/topsongs/limit=${encodeURIComponent(String(limit))}/json`);
        const entries = res?.feed?.entry ?? [];
        const tracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>> = [];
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
          return { provider: 'itunes', tracks: this.decorateTracks(tracks, caps.canImport, caps.canFullStream) };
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
      tracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>>;
      artists: Array<Omit<ExternalArtistDto, 'inLibrary' | 'localArtistId'>>;
    }>(cacheKey);
    if (cached) {
      this.cacheTrackListMetadata(cached.tracks);
      return {
        tracks: this.decorateTracks(cached.tracks, caps.canImport, caps.canFullStream),
        artists: this.decorateArtists(cached.artists),
      };
    }

    const rawTracks: Array<Omit<ExternalTrackDto, 'inLibrary' | 'localTrackId' | 'canImport'>> = [];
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
      tracks: this.decorateTracks(trimmedTracks, caps.canImport, caps.canFullStream),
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
      return {
        filePath,
        contentType: meta.contentType,
        etag: meta.etag,
        sizeBytes: stat.size,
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
    externalId: string
  ): Promise<CachedExternalStream | null> {
    if (!EXTERNAL_ID_RE.test(externalId)) return null;
    const settings = getServerSettings(this.db, this.config);
    if (!settings.discoverEnabled) return null;

    const { ytDlp, ffmpeg } = await this.detectBinaries();
    if (!ytDlp) return null;

    const key = `${provider}:${externalId}`;
    const hash = sha256Hex(key);
    const streamCacheDir = path.join(this.config.cacheDir, 'discover-streams');
    const ttlMs = this.config.discoverStreamCacheTtlHours * 60 * 60 * 1000;

    const cached = await this.tryReadCachedFullStream(streamCacheDir, hash, ttlMs);
    if (cached) return cached;

    return this.streamFlight.run(key, async () => {
      const rechecked = await this.tryReadCachedFullStream(streamCacheDir, hash, ttlMs);
      if (rechecked) return rechecked;

      const meta = await this.resolveTrackMetadata(provider, externalId);
      if (!meta || !meta.title || !meta.artist) return null;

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
        await fs.promises.mkdir(streamCacheDir, { recursive: true });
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
        const finalPath = path.join(streamCacheDir, `${hash}${ext}`);
        const metaPath = path.join(streamCacheDir, `${hash}${STREAM_CACHE_META_SUFFIX}`);
        const etag = `"disc-full-${hash}-${stat.size}"`;
        const metaPayload: CachedStreamMetaFile = {
          ext,
          contentType,
          etag,
          createdAt: Date.now(),
        };

        await fs.promises.rename(producedPath, finalPath);
        const tmpMetaPath = `${metaPath}.${generateId()}.tmp`;
        await fs.promises.writeFile(tmpMetaPath, JSON.stringify(metaPayload));
        await fs.promises.rename(tmpMetaPath, metaPath);
        await cleanupTemps();

        this.evictDiscoverStreamCache().catch(() => {});

        return {
          filePath: finalPath,
          contentType,
          etag,
          sizeBytes: stat.size,
        };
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

    void this.runImportJob(id, payload);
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

      // Trigger incremental scan on import root and link the newly scanned track.
      if (this.scanner.active) {
        await this.scanner.waitForIdle(20_000);
      }
      if (!this.scanner.active) {
        this.scanner.enqueue(importRoot.id, false);
        await this.scanner.waitForIdle(20_000);
      }

      const relPath = path.relative(rootReal, finalPath).split(path.sep).join('/');
      const linked = this.db
        .prepare('SELECT id FROM tracks WHERE root_id = ? AND rel_path = ?')
        .get(importRoot.id, relPath) as { id: string } | undefined;

      this.updateImportJob(jobId, {
        status: 'completed',
        progress: 1,
        mode,
        localTrackId: linked?.id ?? null,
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

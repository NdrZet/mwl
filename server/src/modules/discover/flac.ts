import fs from 'fs';
import path from 'path';
import { normalizeSearchText } from '../../utils/search';

export type AudioQualityTier = 'lossless' | 'lossy' | 'preview' | 'unknown';

export interface FlacVerificationResult {
  isTrueFlac: boolean;
  qualityTier: AudioQualityTier;
  container: string | null;
  codec: string | null;
  lossless: boolean;
  sampleRate: number | null;
  bitDepth: number | null;
  bitrateKbps: number | null;
  durationSec: number;
  channels: number | null;
  reason?: string;
}

export interface LosslessCandidate {
  provider: string;
  id: string;
  username?: string;
  remotePath?: string;
  filename: string;
  title: string;
  artist: string;
  sizeBytes: number;
  bitDepth: number | null;
  sampleRate: number | null;
  durationSec: number | null;
}

export interface LosslessProviderConfig {
  slskdUrl: string | null;
  slskdApiKey: string | null;
  slskdDownloadDir: string | null;
  timeoutMs: number;
}

export interface LosslessProviderAdapter {
  readonly id: string;
  isConfigured(): boolean;
  searchFlac(query: string, limit?: number, expectedDurationSec?: number): Promise<LosslessCandidate[]>;
  fetchFlac(
    candidate: LosslessCandidate,
    destPath: string
  ): Promise<{ filePath: string; verification: FlacVerificationResult } | null>;
}

const FLAC_MAGIC = Buffer.from('fLaC', 'ascii');

/**
 * Checks whether a file starts with the mandatory 4-byte "fLaC" magic header.
 */
export async function hasFlacMagicHeader(filePath: string): Promise<boolean> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, 'r');
    const buf = Buffer.alloc(4);
    const { bytesRead } = await handle.read(buf, 0, 4, 0);
    return bytesRead === 4 && buf.equals(FLAC_MAGIC);
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Verifies real audio container/codec/lossless flags using magic bytes + music-metadata.
 * Rejects lossy files masquerading with a .flac extension and never marks lossy audio as lossless.
 */
export async function verifyAudioFileQuality(filePath: string): Promise<FlacVerificationResult> {
  const magicOk = await hasFlacMagicHeader(filePath);
  try {
    const mm = await import('music-metadata');
    const meta = await mm.parseFile(filePath, { skipCovers: true });
    const fmt = meta.format;
    const container = fmt.container ?? null;
    const codec = fmt.codec ?? null;
    const lossless = Boolean(fmt.lossless);
    const sampleRate = typeof fmt.sampleRate === 'number' && Number.isFinite(fmt.sampleRate) ? fmt.sampleRate : null;
    const bitDepth =
      typeof fmt.bitsPerSample === 'number' && Number.isFinite(fmt.bitsPerSample) ? fmt.bitsPerSample : null;
    const bitrateKbps =
      typeof fmt.bitrate === 'number' && Number.isFinite(fmt.bitrate) ? Math.round(fmt.bitrate / 1000) : null;
    const durationSec = typeof fmt.duration === 'number' && Number.isFinite(fmt.duration) ? fmt.duration : 0;
    const channels =
      typeof fmt.numberOfChannels === 'number' && Number.isFinite(fmt.numberOfChannels)
        ? fmt.numberOfChannels
        : null;

    const isFlacContainer =
      (container ?? '').toUpperCase().includes('FLAC') || (codec ?? '').toUpperCase().includes('FLAC');
    const isTrueFlac = magicOk && isFlacContainer && lossless;

    let qualityTier: AudioQualityTier = 'unknown';
    let reason: string | undefined;
    if (isTrueFlac) {
      qualityTier = 'lossless';
    } else if (lossless) {
      qualityTier = 'lossless';
      reason = magicOk ? 'Non-FLAC lossless container' : 'Missing fLaC magic header';
    } else {
      qualityTier = 'lossy';
      reason = magicOk
        ? 'File has fLaC header but decoded as lossy'
        : `Lossy stream (${codec || container || 'unknown'})`;
    }

    return {
      isTrueFlac,
      qualityTier,
      container,
      codec,
      lossless,
      sampleRate,
      bitDepth,
      bitrateKbps,
      durationSec,
      channels,
      reason,
    };
  } catch (err) {
    return {
      isTrueFlac: false,
      qualityTier: 'unknown',
      container: null,
      codec: null,
      lossless: false,
      sampleRate: null,
      bitDepth: null,
      bitrateKbps: null,
      durationSec: 0,
      channels: null,
      reason: `Metadata parse failed: ${(err as Error).message}`,
    };
  }
}

export function validateOperatorHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function parseFlacCandidateScore(
  cand: LosslessCandidate,
  queryNorm: string,
  expectedDurationSec?: number
): number {
  let score = 0;
  const fnNorm = normalizeSearchText(cand.filename);
  const queryTokens = queryNorm.split(' ').filter(Boolean);
  for (const tok of queryTokens) {
    if (fnNorm.includes(tok)) score += 10;
  }
  if ((cand.bitDepth ?? 0) >= 24) score += 15;
  else if ((cand.bitDepth ?? 0) >= 16) score += 10;
  if ((cand.sampleRate ?? 0) >= 44100) score += 8;
  if (cand.sizeBytes >= 10 * 1024 * 1024) score += 8;
  if (cand.sizeBytes < 1 * 1024 * 1024) score -= 25;
  if (expectedDurationSec && cand.durationSec && Math.abs(cand.durationSec - expectedDurationSec) <= 10) {
    score += 15;
  }
  return score;
}

/**
 * Optional self-hosted Soulseek (slskd) REST API adapter for acquiring genuine FLAC files.
 * Strictly operator-configured via SLSKD_URL / SLSKD_API_KEY / SLSKD_DOWNLOAD_DIR.
 * Never transcodes lossy sources and always validates downloaded files via verifyAudioFileQuality().
 */
export class SlskdLosslessProvider implements LosslessProviderAdapter {
  readonly id = 'slskd';

  constructor(private readonly cfg: LosslessProviderConfig) {}

  isConfigured(): boolean {
    return Boolean(validateOperatorHttpUrl(this.cfg.slskdUrl) && this.cfg.slskdApiKey);
  }

  private getBaseUrl(): string | null {
    return validateOperatorHttpUrl(this.cfg.slskdUrl);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'MWL-Streaming-Server/2.0',
    };
    if (this.cfg.slskdApiKey) {
      h['X-API-Key'] = this.cfg.slskdApiKey;
    }
    return h;
  }

  async searchFlac(
    query: string,
    limit = 10,
    expectedDurationSec?: number
  ): Promise<LosslessCandidate[]> {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl || !this.cfg.slskdApiKey) return [];
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const searchTimeoutMs = Math.min(Math.max(this.cfg.timeoutMs, 3000), 15000);
    const searchIdRes = await fetch(`${baseUrl}/api/v0/searches`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        searchText: `${cleanQuery} flac`,
        searchTimeout: searchTimeoutMs,
      }),
      signal: AbortSignal.timeout(Math.max(this.cfg.timeoutMs, 8000)),
    });
    if (!searchIdRes.ok) return [];

    const searchObj = (await searchIdRes.json()) as { id?: string };
    const searchId = searchObj.id;
    if (!searchId) return [];

    try {
      const deadline = Date.now() + searchTimeoutMs + 1000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 750));
        const stateRes = await fetch(
          `${baseUrl}/api/v0/searches/${encodeURIComponent(searchId)}`,
          {
            headers: this.headers(),
            signal: AbortSignal.timeout(this.cfg.timeoutMs),
          }
        ).catch(() => null);
        if (!stateRes || !stateRes.ok) break;
        const stateObj = (await stateRes.json()) as {
          isComplete?: boolean;
          state?: string;
          responseCount?: number;
        };
        if (stateObj.isComplete || (stateObj.state ?? '').toLowerCase().includes('completed')) {
          break;
        }
        if ((stateObj.responseCount ?? 0) >= 5 && Date.now() + 2000 >= deadline) {
          break;
        }
      }

      const respRes = await fetch(
        `${baseUrl}/api/v0/searches/${encodeURIComponent(searchId)}/responses`,
        {
          headers: this.headers(),
          signal: AbortSignal.timeout(this.cfg.timeoutMs),
        }
      );
      if (!respRes.ok) return [];
      const responses = (await respRes.json()) as Array<{
        username?: string;
        hasFreeUploadSlot?: boolean;
        files?: Array<{
          filename?: string;
          size?: number;
          bitDepth?: number;
          sampleRate?: number;
          length?: number;
          extension?: string;
          isLocked?: boolean;
        }>;
      }>;

      const candidates: Array<LosslessCandidate & { freeSlot: boolean }> = [];
      for (const peer of Array.isArray(responses) ? responses : []) {
        if (!peer.username || !Array.isArray(peer.files)) continue;
        const freeSlot = peer.hasFreeUploadSlot !== false;
        for (const f of peer.files) {
          if (f.isLocked) continue;
          const remotePath = f.filename ?? '';
          const ext = (f.extension ?? '').toLowerCase();
          if (ext !== 'flac' && !remotePath.toLowerCase().endsWith('.flac')) continue;
          const sampleRate = typeof f.sampleRate === 'number' ? f.sampleRate : null;
          if (sampleRate !== null && sampleRate < 44100) continue;
          const durationSec = typeof f.length === 'number' ? f.length : null;
          if (
            expectedDurationSec &&
            expectedDurationSec > 0 &&
            durationSec !== null &&
            Math.abs(durationSec - expectedDurationSec) > 10
          ) {
            continue;
          }
          const sizeBytes = typeof f.size === 'number' && Number.isFinite(f.size) ? f.size : 0;
          if (sizeBytes < 512 * 1024) continue;
          const baseName = path.win32.basename(remotePath.replace(/\//g, '\\'));
          candidates.push({
            provider: this.id,
            id: `${peer.username}:${remotePath}`,
            username: peer.username,
            remotePath,
            filename: baseName,
            title: baseName.replace(/\.flac$/i, ''),
            artist: '',
            sizeBytes,
            bitDepth: typeof f.bitDepth === 'number' ? f.bitDepth : null,
            sampleRate,
            durationSec,
            freeSlot,
          });
        }
      }

      const qNorm = normalizeSearchText(cleanQuery);
      candidates.sort((a, b) => {
        if (a.freeSlot !== b.freeSlot) return a.freeSlot ? -1 : 1;
        return (
          parseFlacCandidateScore(b, qNorm, expectedDurationSec) -
          parseFlacCandidateScore(a, qNorm, expectedDurationSec)
        );
      });
      return candidates.slice(0, limit).map(({ freeSlot: _freeSlot, ...rest }) => rest);
    } finally {
      // Best-effort cleanup of completed search on slskd daemon.
      fetch(`${baseUrl}/api/v0/searches/${encodeURIComponent(searchId)}`, {
        method: 'DELETE',
        headers: this.headers(),
        signal: AbortSignal.timeout(3000),
      }).catch(() => {});
    }
  }

  async fetchFlac(
    candidate: LosslessCandidate,
    destPath: string
  ): Promise<{ filePath: string; verification: FlacVerificationResult } | null> {
    const baseUrl = this.getBaseUrl();
    const downloadDir = this.cfg.slskdDownloadDir;
    if (!baseUrl || !this.cfg.slskdApiKey || !downloadDir || !candidate.username || !candidate.remotePath) {
      return null;
    }

    const enqueueRes = await fetch(
      `${baseUrl}/api/v0/transfers/downloads/${encodeURIComponent(candidate.username)}`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify([{ filename: candidate.remotePath, size: candidate.sizeBytes }]),
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      }
    );
    if (!enqueueRes.ok) return null;

    const realRoot = await fs.promises.realpath(downloadDir).catch(() => null);
    if (!realRoot) return null;

    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      const statusRes = await fetch(
        `${baseUrl}/api/v0/transfers/downloads/${encodeURIComponent(candidate.username)}`,
        {
          headers: this.headers(),
          signal: AbortSignal.timeout(this.cfg.timeoutMs),
        }
      );
      if (!statusRes.ok) continue;
      const statusData = (await statusRes.json()) as {
        directories?: Array<{
          directory?: string;
          files?: Array<{ filename?: string; state?: string; bytesTransferred?: number }>;
        }>;
      };

      const files = (statusData.directories ?? []).flatMap((d) => d.files ?? []);
      const hit = files.find((f) => f.filename === candidate.remotePath);
      if (!hit) continue;
      const state = (hit.state ?? '').toLowerCase();
      if (state.includes('errored') || state.includes('cancelled') || state.includes('rejected') || state.includes('aborted')) {
        return null;
      }
      if (state.includes('succeeded') || state.includes('completed')) {
        const localName = path.basename(candidate.remotePath.replace(/\\/g, '/'));
        const candidatePath = await this.findDownloadedFile(realRoot, localName);
        if (!candidatePath) return null;
        const verification = await verifyAudioFileQuality(candidatePath);
        if (!verification.isTrueFlac) {
          return null;
        }
        await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
        await fs.promises.copyFile(candidatePath, destPath);
        return { filePath: destPath, verification };
      }
    }

    return null;
  }

  private async findDownloadedFile(realRoot: string, fileName: string, depth = 0): Promise<string | null> {
    if (depth > 4) return null;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(realRoot, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const full = path.join(realRoot, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
        const resolved = await fs.promises.realpath(full).catch(() => null);
        if (resolved && resolved.startsWith(realRoot + path.sep)) {
          return resolved;
        }
      } else if (entry.isDirectory()) {
        const nested = await this.findDownloadedFile(full, fileName, depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  }
}

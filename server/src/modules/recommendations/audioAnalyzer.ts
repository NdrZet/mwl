import { ChildProcess, execFile } from 'child_process';
import { promisify } from 'util';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { generateId, normalizeKey } from '../../utils/crypto';
import { resolveContainedFileAsync } from '../../utils/paths';
import { getServerSettings } from '../../utils/settings';
import { AudioFeatureSummary, RecJobRecord, RecJobStatus, TempoBucket } from './types';

const execFileAsync = promisify(execFile);

const FFMPEG_DETECT_CACHE_MS = 60_000;
const FFMPEG_ANALYSIS_TIMEOUT_MS = 25_000;
const MAX_STDERR_TAIL_CHARS = 65_536;
const TAG_SPLIT_RE = /[;/,|•\uff1b\uff0f\uff0c]+/;

const HIGH_ENERGY_KEYWORDS = new Set([
  'metal',
  'heavy metal',
  'death metal',
  'black metal',
  'thrash',
  'punk',
  'hardcore',
  'hardstyle',
  'drum and bass',
  'drum & bass',
  'dnb',
  'dubstep',
  'techno',
  'trance',
  'edm',
  'electro',
  'electronic',
  'dance',
  'club',
  'house',
  'industrial',
  'energetic',
  'aggressive',
  'intense',
  'party',
  'workout',
  'hype',
  'angry',
  'upbeat',
  'euphoric',
  'hyperpop',
  'phonk',
  'trap',
  'rap',
  'hip-hop',
  'hip hop',
  'rock',
  'hard rock',
  'alt rock',
  'alternative rock',
  'grunge',
  'ska',
  'funk',
  'disco',
  'synthwave',
]);

const HIGH_CHILL_KEYWORDS = new Set([
  'ambient',
  'chill',
  'chillout',
  'chillwave',
  'lofi',
  'lo-fi',
  'downtempo',
  'acoustic',
  'classical',
  'piano',
  'sleep',
  'meditation',
  'study',
  'relax',
  'relaxed',
  'relaxing',
  'calm',
  'peaceful',
  'serene',
  'soft',
  'ballad',
  'dream',
  'dreamy',
  'dream pop',
  'shoegaze',
  'jazz',
  'smooth jazz',
  'bossa',
  'bossa nova',
  'folk',
  'indie folk',
  'new age',
  'soundtrack',
  'minimal',
  'mellow',
  'melancholic',
  'sad',
  'ethereal',
  'atmospheric',
  'instrumental',
  'drone',
  'trip-hop',
  'trip hop',
]);

const VIBE_KEYWORD_MAP: ReadonlyArray<[string, string]> = [
  ['ambient', 'ambient'],
  ['acoustic', 'acoustic'],
  ['melanchol', 'melancholic'],
  ['sad', 'sad'],
  ['happy', 'happy'],
  ['cheerful', 'happy'],
  ['joy', 'happy'],
  ['dark', 'dark'],
  ['goth', 'dark'],
  ['doom', 'dark'],
  ['romant', 'romantic'],
  ['love', 'romantic'],
  ['focus', 'focus'],
  ['study', 'focus'],
  ['night', 'night'],
  ['midnight', 'night'],
  ['party', 'party'],
  ['dance', 'party'],
  ['club', 'party'],
  ['workout', 'workout'],
  ['gym', 'workout'],
  ['dream', 'dreamy'],
  ['ethereal', 'dreamy'],
  ['aggress', 'aggressive'],
  ['angry', 'aggressive'],
  ['metal', 'aggressive'],
  ['punk', 'aggressive'],
  ['chill', 'chill'],
  ['relax', 'calm'],
  ['calm', 'calm'],
  ['peace', 'calm'],
  ['sleep', 'calm'],
  ['lofi', 'chill'],
  ['lo-fi', 'chill'],
];

export interface DeriveAudioFeaturesInput {
  lufs?: number | null;
  lra?: number | null;
  truePeakDb?: number | null;
  bpm?: number | null;
  replayGainDb?: number | null;
  mood?: string | null;
  genres?: readonly string[] | null;
  musicalKey?: string | null;
}

export interface DerivedAudioFeatures {
  energy: number;
  chill: number;
  tempoBucket: TempoBucket | null;
  moodTags: string[];
}

export interface Ebur128Metrics {
  lufs: number | null;
  lra: number | null;
  truePeakDb: number | null;
}

interface TrackAnalysisRow {
  id: string;
  rel_path: string;
  mtime_ms: number;
  bpm: number | null;
  musical_key: string | null;
  mood: string | null;
  genre: string | null;
  genres_json: string | null;
  replaygain_db: number | null;
  is_available: number;
  root_path: string;
}

interface FeatureDbRow {
  track_id: string;
  lufs: number | null;
  lra: number | null;
  true_peak_db: number | null;
  bpm: number | null;
  musical_key: string | null;
  energy: number | null;
  chill: number | null;
  tempo_bucket: string | null;
  mood_tags_json: string | null;
  source: string;
  analyzed_at: string;
  file_mtime_ms: number | null;
}

interface RecJobDbRow {
  id: string;
  kind: string;
  status: string;
  total_items: number;
  processed_items: number;
  succeeded_items: number;
  failed_items: number;
  message: string | null;
  error_text: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

function round3(value: number): number {
  return Math.round(clamp01(value) * 1000) / 1000;
}

function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  } catch {
    return [];
  }
}

function isTempoBucket(value: string | null | undefined): value is TempoBucket {
  return value === 'slow' || value === 'mid' || value === 'upbeat' || value === 'fast';
}

function formatFeatureRow(row: FeatureDbRow): AudioFeatureSummary {
  return {
    lufs: row.lufs,
    lra: row.lra,
    truePeakDb: row.true_peak_db,
    bpm: row.bpm,
    musicalKey: row.musical_key,
    energy: row.energy,
    chill: row.chill,
    tempoBucket: isTempoBucket(row.tempo_bucket) ? row.tempo_bucket : null,
    moodTags: parseJsonStringArray(row.mood_tags_json),
    source: row.source,
  };
}

function formatRecJobRow(row: RecJobDbRow): RecJobRecord {
  return {
    id: row.id,
    kind: row.kind as RecJobRecord['kind'],
    status: row.status as RecJobStatus,
    totalItems: row.total_items,
    processedItems: row.processed_items,
    succeededItems: row.succeeded_items,
    failedItems: row.failed_items,
    message: row.message,
    errorText: row.error_text,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
  };
}

/**
 * Parses the Summary section produced by `ffmpeg -filter_complex ebur128=peak=true -f null -`.
 */
export function parseEbur128Summary(stderr: string): Ebur128Metrics {
  if (!stderr) return { lufs: null, lra: null, truePeakDb: null };

  const summaryIdx = stderr.lastIndexOf('Summary:');
  const block = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;

  const parseMetric = (re: RegExp, min: number, max: number): number | null => {
    const match = re.exec(block);
    if (!match?.[1]) return null;
    const n = Number.parseFloat(match[1]);
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return Math.round(n * 100) / 100;
  };

  const lufs = parseMetric(/Integrated loudness:[\s\S]*?\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i, -70, 5)
    ?? parseMetric(/\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i, -70, 5);
  const lra = parseMetric(/Loudness range:[\s\S]*?\bLRA:\s*(\d+(?:\.\d+)?)\s*LU\b/i, 0, 60)
    ?? parseMetric(/\bLRA:\s*(\d+(?:\.\d+)?)\s*LU\b/i, 0, 60);
  const truePeakDb = parseMetric(/True peak:[\s\S]*?\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/i, -120, 20)
    ?? parseMetric(/\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/i, -120, 20);

  return { lufs, lra, truePeakDb };
}

/**
 * Pure helper deriving calibrated [0..1] energy & chill scores, tempo bucket,
 * and normalized mood/vibe tags from loudness, dynamic range, BPM, ReplayGain, and text tags.
 */
export function deriveAudioFeatures(input: DeriveAudioFeaturesInput): DerivedAudioFeatures {
  const lufs = typeof input.lufs === 'number' && Number.isFinite(input.lufs) ? input.lufs : null;
  const lra = typeof input.lra === 'number' && Number.isFinite(input.lra) ? input.lra : null;
  const bpm =
    typeof input.bpm === 'number' && Number.isFinite(input.bpm) && input.bpm > 0
      ? Math.max(20, Math.min(300, input.bpm))
      : null;
  const replayGainDb =
    typeof input.replayGainDb === 'number' && Number.isFinite(input.replayGainDb)
      ? Math.max(-40, Math.min(40, input.replayGainDb))
      : null;

  // ReplayGain 2.0 references -18 LUFS: loud track has negative gain (e.g. -9 dB -> -9 LUFS).
  const effectiveLufs = lufs !== null ? lufs : replayGainDb !== null ? -18 - replayGainDb : null;
  const lufsFromDirect = lufs !== null;

  let tempoBucket: TempoBucket | null = null;
  if (bpm !== null) {
    if (bpm < 90) tempoBucket = 'slow';
    else if (bpm < 118) tempoBucket = 'mid';
    else if (bpm < 142) tempoBucket = 'upbeat';
    else tempoBucket = 'fast';
  }

  const rawMoodTokens = (input.mood ?? '')
    .split(TAG_SPLIT_RE)
    .map((s) => normalizeKey(s))
    .filter((s) => s.length > 0 && s.length <= 48);

  const normalizedGenres = (input.genres ?? [])
    .flatMap((g) => g.split(TAG_SPLIT_RE))
    .map((s) => normalizeKey(s))
    .filter((s) => s.length > 0 && s.length <= 64);

  const allTextTags = [...rawMoodTokens, ...normalizedGenres];

  let highEnergyHits = 0;
  let highChillHits = 0;
  for (const tag of allTextTags) {
    if (HIGH_ENERGY_KEYWORDS.has(tag)) {
      highEnergyHits++;
    } else {
      for (const kw of HIGH_ENERGY_KEYWORDS) {
        if (kw.length >= 4 && tag.includes(kw)) {
          highEnergyHits += 0.6;
          break;
        }
      }
    }
    if (HIGH_CHILL_KEYWORDS.has(tag)) {
      highChillHits++;
    } else {
      for (const kw of HIGH_CHILL_KEYWORDS) {
        if (kw.length >= 4 && tag.includes(kw)) {
          highChillHits += 0.6;
          break;
        }
      }
    }
  }

  const hasTagPrior = highEnergyHits > 0 || highChillHits > 0;
  const tagBias = hasTagPrior
    ? (highEnergyHits - highChillHits) / (highEnergyHits + highChillHits + 0.5)
    : 0;
  const tagEnergyPrior = clamp01(0.5 + tagBias * 0.42);
  const tagChillPrior = clamp01(0.5 - tagBias * 0.44);

  let energyNum = 0;
  let energyDen = 0;
  let chillNum = 0;
  let chillDen = 0;

  if (effectiveLufs !== null) {
    // Map -26 LUFS (very quiet/ambient) -> 0.0, -6 LUFS (loud compressed) -> 1.0.
    const loudnessEnergy = clamp01((effectiveLufs + 26) / 20);
    const eWeight = lufsFromDirect ? 0.45 : 0.35;
    const cWeight = lufsFromDirect ? 0.40 : 0.30;
    energyNum += loudnessEnergy * eWeight;
    energyDen += eWeight;
    chillNum += (1 - loudnessEnergy) * cWeight;
    chillDen += cWeight;
  }

  if (lra !== null) {
    // Low LRA (~2 LU) = heavily compressed wall-of-sound; high LRA (~16 LU) = wide dynamic range.
    const dynamicChill = clamp01((lra - 2) / 14);
    const compressionEnergy = 1 - dynamicChill;
    energyNum += compressionEnergy * 0.20;
    energyDen += 0.20;
    chillNum += dynamicChill * 0.25;
    chillDen += 0.25;
  }

  if (bpm !== null) {
    // Map 60 BPM -> 0.0, 160+ BPM -> 1.0.
    const bpmEnergy = clamp01((bpm - 60) / 100);
    energyNum += bpmEnergy * 0.25;
    energyDen += 0.25;
    chillNum += (1 - bpmEnergy) * 0.20;
    chillDen += 0.20;
  }

  if (hasTagPrior) {
    const hasAcousticOrTempo = effectiveLufs !== null || lra !== null || bpm !== null;
    const eTagWeight = hasAcousticOrTempo ? 0.18 : 0.65;
    const cTagWeight = hasAcousticOrTempo ? 0.22 : 0.65;
    energyNum += tagEnergyPrior * eTagWeight;
    energyDen += eTagWeight;
    chillNum += tagChillPrior * cTagWeight;
    chillDen += cTagWeight;
  }

  const energy = energyDen > 0 ? round3(energyNum / energyDen) : 0.5;
  const chill = chillDen > 0 ? round3(chillNum / chillDen) : 0.5;

  const moodTagSet = new Set<string>();
  const addMoodTag = (tag: string) => {
    const clean = normalizeKey(tag);
    if (clean && clean.length <= 32 && moodTagSet.size < 8) {
      moodTagSet.add(clean);
    }
  };

  for (const m of rawMoodTokens) {
    addMoodTag(m);
  }
  for (const tag of allTextTags) {
    for (const [needle, canonical] of VIBE_KEYWORD_MAP) {
      if (tag.includes(needle)) {
        addMoodTag(canonical);
      }
    }
  }

  if (energy >= 0.72) {
    addMoodTag('energetic');
    if (bpm !== null && bpm >= 126) addMoodTag('workout');
  }
  if (chill >= 0.68) {
    addMoodTag('chill');
    if (energy <= 0.36) addMoodTag('calm');
  }
  if (tempoBucket === 'slow' && chill >= 0.55) {
    addMoodTag('mellow');
  }
  if ((tempoBucket === 'upbeat' || tempoBucket === 'fast') && energy >= 0.6) {
    addMoodTag('upbeat');
  }
  if (lra !== null && lra >= 11) {
    addMoodTag('dynamic');
  }
  if (energy >= 0.38 && energy <= 0.62 && chill >= 0.45 && chill <= 0.68) {
    addMoodTag('focus');
  }

  return {
    energy,
    chill,
    tempoBucket,
    moodTags: [...moodTagSet],
  };
}

export class AudioAnalyzerService {
  private ffmpegCache: { checkedAt: number; path: string | null } | null = null;
  private activeJobId: string | null = null;
  private activePromise: Promise<void> | null = null;
  private readonly cancelledJobs = new Set<string>();
  private readonly activeChildren = new Set<ChildProcess>();
  private disposed = false;

  async waitForIdle(timeoutMs = 15_000): Promise<boolean> {
    if (!this.activePromise) return true;
    return await Promise.race([
      this.activePromise.then(() => true),
      new Promise<boolean>((resolve) => {
        const t = setTimeout(() => resolve(false), timeoutMs);
        t.unref?.();
      }),
    ]);
  }

  constructor(
    private readonly db: SqliteDb,
    private readonly config: AppConfig
  ) {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        UPDATE rec_jobs
        SET status = 'failed',
            error_text = 'Interrupted by server restart',
            finished_at = ?
        WHERE kind = 'audio_analysis' AND status IN ('queued', 'running')
      `)
      .run(nowIso);
  }

  private async detectFfmpegPath(): Promise<string | null> {
    if (
      this.ffmpegCache &&
      Date.now() - this.ffmpegCache.checkedAt < FFMPEG_DETECT_CACHE_MS
    ) {
      return this.ffmpegCache.path;
    }

    const candidates = [
      this.config.ffmpegPath,
      'ffmpeg',
      ...(process.platform === 'win32' ? ['C:\\ffmpeg\\bin\\ffmpeg.exe'] : []),
    ].filter((v): v is string => Boolean(v && v.trim() && !/[;&|`$<>]/.test(v)));

    let found: string | null = null;
    for (const candidate of candidates) {
      try {
        await execFileAsync(candidate, ['-version'], { timeout: 5000, windowsHide: true });
        found = candidate;
        break;
      } catch {
        continue;
      }
    }

    this.ffmpegCache = { checkedAt: Date.now(), path: found };
    return found;
  }

  async isFfmpegAvailable(): Promise<boolean> {
    return (await this.detectFfmpegPath()) !== null;
  }

  private runFfmpegEbur128(ffmpegPath: string, absPath: string): Promise<Ebur128Metrics | null> {
    return new Promise((resolve) => {
      if (this.disposed) {
        resolve(null);
        return;
      }

      let settled = false;
      let timedOut = false;
      let stderrTail = '';

      const finish = (result: Ebur128Metrics | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeChildren.delete(child);
        resolve(result);
      };

      let child: ChildProcess;
      try {
        child = execFile(
          ffmpegPath,
          ['-nostdin', '-hide_banner', '-i', absPath, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-'],
          { windowsHide: true }
        );
      } catch {
        resolve(null);
        return;
      }

      this.activeChildren.add(child);
      child.stdout?.resume();

      child.stderr?.on('data', (chunk: Buffer | string) => {
        const str = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        stderrTail += str;
        if (stderrTail.length > MAX_STDERR_TAIL_CHARS * 2) {
          stderrTail = stderrTail.slice(-MAX_STDERR_TAIL_CHARS);
        }
      });

      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore already exited child.
        }
        finish(null);
      }, FFMPEG_ANALYSIS_TIMEOUT_MS);
      timer.unref?.();

      child.on('error', () => {
        finish(null);
      });

      child.on('close', (code) => {
        if (timedOut || this.disposed || code !== 0) {
          finish(null);
          return;
        }
        const metrics = parseEbur128Summary(stderrTail);
        if (metrics.lufs === null && metrics.lra === null && metrics.truePeakDb === null) {
          finish(null);
          return;
        }
        finish(metrics);
      });
    });
  }

  private upsertFeatures(
    trackId: string,
    payload: {
      lufs: number | null;
      lra: number | null;
      truePeakDb: number | null;
      bpm: number | null;
      musicalKey: string | null;
      energy: number;
      chill: number;
      tempoBucket: TempoBucket | null;
      moodTags: string[];
      source: 'ffmpeg_ebur128' | 'tags';
      fileMtimeMs: number;
    }
  ): AudioFeatureSummary {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO track_audio_features (
          track_id, lufs, lra, true_peak_db, bpm, musical_key,
          energy, chill, tempo_bucket, mood_tags_json,
          source, analyzed_at, file_mtime_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(track_id) DO UPDATE SET
          lufs = excluded.lufs,
          lra = excluded.lra,
          true_peak_db = excluded.true_peak_db,
          bpm = excluded.bpm,
          musical_key = excluded.musical_key,
          energy = excluded.energy,
          chill = excluded.chill,
          tempo_bucket = excluded.tempo_bucket,
          mood_tags_json = excluded.mood_tags_json,
          source = excluded.source,
          analyzed_at = excluded.analyzed_at,
          file_mtime_ms = excluded.file_mtime_ms
      `)
      .run(
        trackId,
        payload.lufs,
        payload.lra,
        payload.truePeakDb,
        payload.bpm,
        payload.musicalKey,
        payload.energy,
        payload.chill,
        payload.tempoBucket,
        JSON.stringify(payload.moodTags),
        payload.source,
        nowIso,
        payload.fileMtimeMs
      );

    return {
      lufs: payload.lufs,
      lra: payload.lra,
      truePeakDb: payload.truePeakDb,
      bpm: payload.bpm,
      musicalKey: payload.musicalKey,
      energy: payload.energy,
      chill: payload.chill,
      tempoBucket: payload.tempoBucket,
      moodTags: payload.moodTags,
      source: payload.source,
    };
  }

  async analyzeTrack(
    trackId: string,
    opts?: { force?: boolean }
  ): Promise<AudioFeatureSummary | null> {
    const track = this.db
      .prepare(`
        SELECT t.id, t.rel_path, t.mtime_ms, t.bpm, t.musical_key, t.mood,
               t.genre, t.genres_json, t.replaygain_db, t.is_available,
               r.path AS root_path
        FROM tracks t
        JOIN library_roots r ON r.id = t.root_id
        WHERE t.id = ?
      `)
      .get(trackId) as TrackAnalysisRow | undefined;

    if (!track || track.is_available !== 1) return null;

    const existing = this.db
      .prepare('SELECT * FROM track_audio_features WHERE track_id = ?')
      .get(track.id) as FeatureDbRow | undefined;

    if (
      !opts?.force &&
      existing &&
      existing.source === 'ffmpeg_ebur128' &&
      existing.file_mtime_ms === track.mtime_ms
    ) {
      return formatFeatureRow(existing);
    }

    const genres = parseJsonStringArray(track.genres_json);
    if (genres.length === 0 && track.genre?.trim()) {
      genres.push(track.genre.trim());
    }

    const settings = getServerSettings(this.db, this.config);
    const ffmpegPath = settings.audioAnalysisEnabled ? await this.detectFfmpegPath() : null;

    if (ffmpegPath) {
      const absPath = await resolveContainedFileAsync(track.root_path, track.rel_path);
      if (absPath) {
        const metrics = await this.runFfmpegEbur128(ffmpegPath, absPath);
        if (metrics) {
          const derived = deriveAudioFeatures({
            lufs: metrics.lufs,
            lra: metrics.lra,
            truePeakDb: metrics.truePeakDb,
            bpm: track.bpm,
            replayGainDb: track.replaygain_db,
            mood: track.mood,
            genres,
            musicalKey: track.musical_key,
          });
          return this.upsertFeatures(track.id, {
            lufs: metrics.lufs,
            lra: metrics.lra,
            truePeakDb: metrics.truePeakDb,
            bpm: track.bpm,
            musicalKey: track.musical_key,
            energy: derived.energy,
            chill: derived.chill,
            tempoBucket: derived.tempoBucket,
            moodTags: derived.moodTags,
            source: 'ffmpeg_ebur128',
            fileMtimeMs: track.mtime_ms,
          });
        }
      }
    }

    // Fallback: do not overwrite an existing ffmpeg_ebur128 measurement unless force=true.
    if (!opts?.force && existing && existing.source === 'ffmpeg_ebur128') {
      return formatFeatureRow(existing);
    }

    const derived = deriveAudioFeatures({
      bpm: track.bpm,
      replayGainDb: track.replaygain_db,
      mood: track.mood,
      genres,
      musicalKey: track.musical_key,
    });

    return this.upsertFeatures(track.id, {
      lufs: null,
      lra: null,
      truePeakDb: null,
      bpm: track.bpm,
      musicalKey: track.musical_key,
      energy: derived.energy,
      chill: derived.chill,
      tempoBucket: derived.tempoBucket,
      moodTags: derived.moodTags,
      source: 'tags',
      fileMtimeMs: track.mtime_ms,
    });
  }

  getJob(jobId: string): RecJobRecord | null {
    const row = this.db
      .prepare("SELECT * FROM rec_jobs WHERE id = ? AND kind = 'audio_analysis'")
      .get(jobId) as RecJobDbRow | undefined;
    return row ? formatRecJobRow(row) : null;
  }

  listJobs(limit = 20): RecJobRecord[] {
    const clamped = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = this.db
      .prepare("SELECT * FROM rec_jobs WHERE kind = 'audio_analysis' ORDER BY created_at DESC LIMIT ?")
      .all(clamped) as RecJobDbRow[];
    return rows.map(formatRecJobRow);
  }

  cancelJob(jobId: string): RecJobRecord | null {
    const row = this.db
      .prepare("SELECT * FROM rec_jobs WHERE id = ? AND kind = 'audio_analysis'")
      .get(jobId) as RecJobDbRow | undefined;
    if (!row) return null;
    if (row.status === 'completed' || row.status === 'failed' || row.status === 'cancelled') {
      return formatRecJobRow(row);
    }

    this.cancelledJobs.add(jobId);
    if (this.activeJobId === jobId) {
      for (const child of this.activeChildren) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore already exited child.
        }
      }
    } else if (row.status === 'queued') {
      this.db
        .prepare("UPDATE rec_jobs SET status = 'cancelled', message = 'Cancelled by admin', finished_at = ? WHERE id = ?")
        .run(new Date().toISOString(), jobId);
    }

    return this.getJob(jobId);
  }

  startBatchJob(opts?: { limit?: number; force?: boolean }): RecJobRecord {
    // Prevent overlapping active audio_analysis jobs by returning the active job record.
    if (this.activeJobId) {
      const existing = this.getJob(this.activeJobId);
      if (existing && (existing.status === 'queued' || existing.status === 'running')) {
        return existing;
      }
    }
    const dbActive = this.db
      .prepare(`
        SELECT * FROM rec_jobs
        WHERE kind = 'audio_analysis' AND status IN ('queued', 'running')
        ORDER BY created_at DESC
        LIMIT 1
      `)
      .get() as RecJobDbRow | undefined;
    if (dbActive) {
      return formatRecJobRow(dbActive);
    }

    const jobId = generateId();
    const nowIso = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO rec_jobs (
          id, kind, status, total_items, processed_items, succeeded_items, failed_items,
          message, created_at
        ) VALUES (?, 'audio_analysis', 'queued', 0, 0, 0, 0, 'Queued audio analysis', ?)
      `)
      .run(jobId, nowIso);

    this.activeJobId = jobId;
    this.activePromise = this.runBatchJob(jobId, opts).finally(() => {
      if (this.activeJobId === jobId) {
        this.activeJobId = null;
      }
      this.cancelledJobs.delete(jobId);
      this.activePromise = null;
    });

    return this.getJob(jobId)!;
  }

  private async runBatchJob(
    jobId: string,
    opts?: { limit?: number; force?: boolean }
  ): Promise<void> {
    if (this.disposed || this.cancelledJobs.has(jobId)) {
      this.db
        .prepare("UPDATE rec_jobs SET status = 'cancelled', message = 'Cancelled', finished_at = ? WHERE id = ?")
        .run(new Date().toISOString(), jobId);
      return;
    }

    const startedAt = new Date().toISOString();
    this.db
      .prepare("UPDATE rec_jobs SET status = 'running', started_at = ? WHERE id = ?")
      .run(startedAt, jobId);

    try {
      const settings = getServerSettings(this.db, this.config);
      const ffmpegPath = settings.audioAnalysisEnabled ? await this.detectFfmpegPath() : null;
      const force = Boolean(opts?.force);
      const limit =
        typeof opts?.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0
          ? Math.min(50_000, Math.trunc(opts.limit))
          : null;

      let statusNote: string;
      if (!settings.audioAnalysisEnabled) {
        statusNote = 'Audio analysis is disabled in settings; derived fallback features from track tags';
      } else if (!ffmpegPath) {
        statusNote = 'ffmpeg is unavailable; derived fallback features from track tags';
      } else {
        statusNote = 'Running ffmpeg EBU R128 audio analysis';
      }

      const useFfmpeg = Boolean(ffmpegPath);
      const limitSql = limit !== null ? 'LIMIT ?' : '';
      const params: unknown[] = limit !== null ? [limit] : [];

      let candidateRows: Array<{ id: string }>;
      if (force) {
        candidateRows = this.db
          .prepare(`
            SELECT t.id
            FROM tracks t
            WHERE t.is_available = 1
            ORDER BY t.updated_at DESC, t.id ASC
            ${limitSql}
          `)
          .all(...params) as Array<{ id: string }>;
      } else if (useFfmpeg) {
        candidateRows = this.db
          .prepare(`
            SELECT t.id
            FROM tracks t
            LEFT JOIN track_audio_features f ON f.track_id = t.id
            WHERE t.is_available = 1
              AND (
                f.track_id IS NULL
                OR f.source != 'ffmpeg_ebur128'
                OR f.file_mtime_ms IS NULL
                OR f.file_mtime_ms != t.mtime_ms
              )
            ORDER BY t.updated_at DESC, t.id ASC
            ${limitSql}
          `)
          .all(...params) as Array<{ id: string }>;
      } else {
        candidateRows = this.db
          .prepare(`
            SELECT t.id
            FROM tracks t
            LEFT JOIN track_audio_features f ON f.track_id = t.id
            WHERE t.is_available = 1
              AND (
                f.track_id IS NULL
                OR f.file_mtime_ms IS NULL
                OR f.file_mtime_ms != t.mtime_ms
              )
            ORDER BY t.updated_at DESC, t.id ASC
            ${limitSql}
          `)
          .all(...params) as Array<{ id: string }>;
      }

      const totalItems = candidateRows.length;
      const updateProgress = this.db.prepare(`
        UPDATE rec_jobs
        SET total_items = ?, processed_items = ?, succeeded_items = ?, failed_items = ?, message = ?
        WHERE id = ?
      `);
      updateProgress.run(totalItems, 0, 0, 0, statusNote, jobId);

      let processed = 0;
      let succeeded = 0;
      let failed = 0;
      let ffmpegMeasured = 0;
      let tagFallbackCount = 0;
      let cursor = 0;

      const concurrency = Math.max(1, Math.min(8, this.config.audioAnalysisConcurrency));

      const worker = async () => {
        while (!this.disposed && !this.cancelledJobs.has(jobId)) {
          const idx = cursor++;
          const row = candidateRows[idx];
          if (!row) break;

          try {
            const res = await this.analyzeTrack(row.id, { force });
            if (res) {
              succeeded++;
              if (res.source === 'ffmpeg_ebur128') ffmpegMeasured++;
              else tagFallbackCount++;
            } else {
              failed++;
            }
          } catch {
            failed++;
          }

          processed++;
          if (processed % 5 === 0 || processed === totalItems) {
            updateProgress.run(totalItems, processed, succeeded, failed, statusNote, jobId);
          }
        }
      };

      const workerCount = Math.min(concurrency, Math.max(1, totalItems));
      if (totalItems > 0) {
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
      }

      const finishedAt = new Date().toISOString();
      if (this.disposed) {
        return;
      }
      if (this.cancelledJobs.has(jobId)) {
        this.db
          .prepare(`
            UPDATE rec_jobs
            SET status = 'cancelled',
                total_items = ?, processed_items = ?, succeeded_items = ?, failed_items = ?,
                message = ?, finished_at = ?
            WHERE id = ?
          `)
          .run(totalItems, processed, succeeded, failed, 'Cancelled', finishedAt, jobId);
        return;
      }

      const finalMessage = !settings.audioAnalysisEnabled
        ? `Audio analysis disabled; generated tag-derived features for ${tagFallbackCount} track(s)`
        : !ffmpegPath
          ? `ffmpeg unavailable; generated tag-derived features for ${tagFallbackCount} track(s)`
          : totalItems === 0
            ? 'All available tracks already have up-to-date audio features'
            : `Analyzed ${ffmpegMeasured} track(s) via ffmpeg EBU R128${tagFallbackCount > 0 ? ` (${tagFallbackCount} tag fallback)` : ''}`;

      this.db
        .prepare(`
          UPDATE rec_jobs
          SET status = 'completed',
              total_items = ?, processed_items = ?, succeeded_items = ?, failed_items = ?,
              message = ?, finished_at = ?
          WHERE id = ?
        `)
        .run(totalItems, processed, succeeded, failed, finalMessage, finishedAt, jobId);
    } catch (err) {
      if (this.disposed) return;
      try {
        this.db
          .prepare(`
            UPDATE rec_jobs
            SET status = 'failed', error_text = ?, finished_at = ?
            WHERE id = ?
          `)
          .run((err as Error).message || 'Audio analysis job failed', new Date().toISOString(), jobId);
      } catch {
        // Ignore DB close race during shutdown.
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.activeJobId) {
      this.cancelledJobs.add(this.activeJobId);
    }
    for (const child of this.activeChildren) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already exited child.
      }
    }
    this.activeChildren.clear();
  }
}

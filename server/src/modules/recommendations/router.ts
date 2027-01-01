import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppConfig } from '../../config';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { RecommendationsService } from './service';
import type {
  FeedbackTargetType,
  HomeRequestOptions,
  RadioRequestOptions,
  RecUserEventInput,
  UserFeedbackInput,
  UserRecPreferencesPatch,
} from './types';

const boolQuerySchema = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const optionalTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined));

const homeQuerySchema = z.object({
  includeExternal: boolQuerySchema.default(true),
  mood: optionalTrimmedString(64),
  energy: z
    .union([z.enum(['low', 'medium', 'high']), z.literal('')])
    .optional()
    .transform((v) => (v ? v : undefined)),
  localHour: z.coerce.number().int().min(0).max(23).optional(),
  tzOffsetMin: z.coerce.number().int().min(-840).max(840).optional(),
  refresh: boolQuerySchema.default(false),
  explorationWeight: z.coerce.number().finite().min(0).max(1).optional(),
});

const radioQuerySchema = z.object({
  trackId: optionalTrimmedString(160),
  artistId: optionalTrimmedString(160),
  mixId: optionalTrimmedString(120),
  mood: optionalTrimmedString(64),
  seedProvider: z
    .union([z.enum(['deezer', 'itunes']), z.literal('')])
    .optional()
    .transform((v) => (v ? v : undefined)),
  seedExternalId: z
    .union([z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'Invalid seedExternalId'), z.literal('')])
    .optional()
    .transform((v) => (v ? v : undefined)),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  includeExternal: boolQuerySchema.default(true),
  excludeTrackIds: z.string().max(25000).optional(),
  sessionToken: optionalTrimmedString(256),
  energyTarget: z.coerce.number().finite().min(0).max(1).optional(),
  explorationWeight: z.coerce.number().finite().min(0).max(1).optional(),
  localHour: z.coerce.number().int().min(0).max(23).optional(),
});

const similarArtistsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(30).default(12),
  includeExternal: boolQuerySchema.default(true),
});

const mixDetailQuerySchema = z.object({
  refresh: boolQuerySchema.default(false),
  localHour: z.coerce.number().int().min(0).max(23).optional(),
});

const saveMixBodySchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(500).optional(),
});

const feedbackTargetTypeSchema = z.enum(['track', 'artist', 'genre']);

const feedbackQuerySchema = z.object({
  targetType: z
    .union([feedbackTargetTypeSchema, z.literal('')])
    .optional()
    .transform((v) => (v ? v : undefined)),
});

const upsertFeedbackBodySchema = z.object({
  targetType: feedbackTargetTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  feedback: z.enum(['dislike', 'hide', 'less_like_this']),
  reason: z.string().trim().max(200).nullable().optional(),
  expiresInDays: z.coerce.number().finite().min(0).max(3650).nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

const updatePreferencesBodySchema = z.object({
  explorationWeight: z.coerce.number().finite().min(0).max(1).optional(),
  diversityStrength: z.coerce.number().finite().min(0).max(1).optional(),
  externalRatio: z.coerce.number().finite().min(0).max(0.5).optional(),
  timezoneOffsetMin: z.coerce.number().int().min(-840).max(840).optional(),
  preferredMoods: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
});

const recEventItemSchema = z.object({
  eventType: z.enum([
    'impression',
    'click',
    'play_start',
    'play_complete',
    'fast_skip',
    'save_mix',
    'radio_seed',
    'dismiss',
  ]),
  surface: z.string().trim().min(1).max(120),
  trackId: z.string().trim().min(1).max(160).optional(),
  artistId: z.string().trim().min(1).max(160).optional(),
  mixId: z.string().trim().min(1).max(120).optional(),
  provider: z.enum(['deezer', 'itunes']).optional(),
  externalId: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
  position: z.coerce.number().int().min(0).max(1000).optional(),
  sessionToken: z.string().trim().min(1).max(256).optional(),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});

const recEventsBodySchema = z.union([
  z.object({
    events: z.array(recEventItemSchema).min(1).max(50),
  }),
  recEventItemSchema,
]);

function parseExcludeTrackIds(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= 500) break;
  }
  return out.length > 0 ? out : undefined;
}

function normalizeFeedbackInput(body: z.infer<typeof upsertFeedbackBodySchema>): UserFeedbackInput {
  let expiresInDays = body.expiresInDays ?? null;
  if (expiresInDays === null && body.expiresAt) {
    const targetMs = Date.parse(body.expiresAt);
    if (!Number.isFinite(targetMs)) {
      throw Errors.validation('Invalid expiresAt timestamp');
    }
    const diffDays = (targetMs - Date.now()) / 86_400_000;
    if (diffDays <= 0) {
      throw Errors.validation('expiresAt must be in the future');
    }
    expiresInDays = Math.min(3650, diffDays);
  }
  return {
    targetType: body.targetType,
    targetId: body.targetId,
    feedback: body.feedback,
    reason: body.reason ?? null,
    expiresInDays,
  };
}

export function createRecommendationsRouter(
  db: SqliteDb,
  recommendations: RecommendationsService,
  config?: AppConfig
) {
  const router = Router();
  const isTestEnv = config ? config.nodeEnv === 'test' : process.env.NODE_ENV === 'test';

  const readLimiter = rateLimit({
    windowMs: 60_000,
    limit: isTestEnv ? 5000 : 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many recommendation requests' } },
  });

  const writeLimiter = rateLimit({
    windowMs: 60_000,
    limit: isTestEnv ? 5000 : 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Too many recommendation mutations' } },
  });

  router.get(
    '/home',
    readLimiter,
    asyncHandler(async (req, res) => {
      const q = homeQuerySchema.parse(req.query);
      const opts: HomeRequestOptions = {
        includeExternal: q.includeExternal,
        mood: q.mood,
        energy: q.energy,
        localHour: q.localHour,
        timezoneOffsetMin: q.tzOffsetMin,
        refresh: q.refresh,
        explorationWeight: q.explorationWeight,
      };
      const data = await recommendations.getHome(req.user!.id, opts);
      res.json(data);
    })
  );

  router.get(
    '/radio',
    readLimiter,
    asyncHandler(async (req, res) => {
      const q = radioQuerySchema.parse(req.query);
      const opts: RadioRequestOptions = {
        trackId: q.trackId,
        artistId: q.artistId,
        mixId: q.mixId,
        mood: q.mood,
        seedProvider: q.seedProvider,
        seedExternalId: q.seedExternalId,
        limit: q.limit,
        includeExternal: q.includeExternal,
        excludeTrackIds: parseExcludeTrackIds(q.excludeTrackIds),
        sessionToken: q.sessionToken,
        energyTarget: q.energyTarget,
        explorationWeight: q.explorationWeight,
        localHour: q.localHour,
      };
      const data = await recommendations.getRadio(req.user!.id, opts);
      res.json(data);
    })
  );

  router.get(
    '/similar-artists/:artistId',
    readLimiter,
    asyncHandler(async (req, res) => {
      const artistId = String(req.params.artistId);
      const exists = db.prepare('SELECT id FROM artists WHERE id = ?').get(artistId);
      if (!exists) throw Errors.notFound('Artist not found');
      const q = similarArtistsQuerySchema.parse(req.query);
      const data = await recommendations.getSimilarArtists(artistId, {
        limit: q.limit,
        includeExternal: q.includeExternal,
      });
      res.json(data);
    })
  );

  router.get(
    '/mixes/:mixId',
    readLimiter,
    asyncHandler(async (req, res) => {
      const mixId = String(req.params.mixId ?? '').trim();
      if (!mixId || mixId.length > 120) {
        throw Errors.validation('Invalid mixId');
      }
      const q = mixDetailQuerySchema.parse(req.query);
      const mix = await recommendations.getMixDetail(req.user!.id, mixId, {
        refresh: q.refresh,
        localHour: q.localHour,
      });
      if (!mix) throw Errors.notFound('Mix not found');
      res.json(mix);
    })
  );

  router.post(
    '/mixes/:mixId/save',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const mixId = String(req.params.mixId ?? '').trim();
      if (!mixId || mixId.length > 120) {
        throw Errors.validation('Invalid mixId');
      }
      const body = saveMixBodySchema.parse(req.body ?? {});
      const saved = await recommendations.saveMixAsPlaylist(req.user!.id, mixId, body);
      if (!saved) throw Errors.notFound('Mix not found');
      res.status(201).json(saved);
    })
  );

  router.get(
    '/feedback',
    asyncHandler(async (req, res) => {
      const q = feedbackQuerySchema.parse(req.query);
      const items = await recommendations.listFeedback(req.user!.id, q.targetType);
      res.json({ items });
    })
  );

  const upsertFeedbackHandler = asyncHandler(async (req, res) => {
    const body = upsertFeedbackBodySchema.parse(req.body ?? {});
    const input = normalizeFeedbackInput(body);
    const item = await recommendations.upsertFeedback(req.user!.id, input);
    res.status(201).json({ item });
  });

  router.post('/feedback', writeLimiter, upsertFeedbackHandler);
  router.put('/feedback', writeLimiter, upsertFeedbackHandler);

  router.delete(
    '/feedback/:targetType/:targetId',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const parsedType = feedbackTargetTypeSchema.safeParse(req.params.targetType);
      if (!parsedType.success) {
        throw Errors.validation('targetType must be one of: track, artist, genre');
      }
      const targetId = String(req.params.targetId ?? '').trim();
      if (!targetId || targetId.length > 160) {
        throw Errors.validation('Invalid targetId');
      }
      await recommendations.deleteFeedback(
        req.user!.id,
        parsedType.data as FeedbackTargetType,
        targetId
      );
      res.status(204).end();
    })
  );

  router.get(
    '/preferences',
    asyncHandler(async (req, res) => {
      const prefs = await recommendations.getPreferences(req.user!.id);
      res.json(prefs);
    })
  );

  router.patch(
    '/preferences',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const body = updatePreferencesBodySchema.parse(req.body ?? {});
      const patch: UserRecPreferencesPatch = {
        ...(body.explorationWeight !== undefined ? { explorationWeight: body.explorationWeight } : {}),
        ...(body.diversityStrength !== undefined ? { diversityStrength: body.diversityStrength } : {}),
        ...(body.externalRatio !== undefined ? { externalRatio: body.externalRatio } : {}),
        ...(body.timezoneOffsetMin !== undefined ? { timezoneOffsetMin: body.timezoneOffsetMin } : {}),
        ...(body.preferredMoods !== undefined ? { preferredMoods: body.preferredMoods } : {}),
      };
      const prefs = await recommendations.updatePreferences(req.user!.id, patch);
      res.json(prefs);
    })
  );

  router.get(
    '/profile',
    asyncHandler(async (req, res) => {
      const profile = await recommendations.getTasteProfile(req.user!.id);
      res.json(profile);
    })
  );

  router.post(
    '/events',
    writeLimiter,
    asyncHandler(async (req, res) => {
      const parsed = recEventsBodySchema.parse(req.body ?? {});
      const events: RecUserEventInput[] = 'events' in parsed ? parsed.events : [parsed];
      const result: unknown = await recommendations.recordUserEvents(req.user!.id, events);
      const accepted =
        typeof result === 'number'
          ? result
          : result &&
              typeof result === 'object' &&
              'accepted' in result &&
              typeof (result as { accepted: unknown }).accepted === 'number'
            ? (result as { accepted: number }).accepted
            : events.length;
      res.status(202).json({ accepted });
    })
  );

  return router;
}

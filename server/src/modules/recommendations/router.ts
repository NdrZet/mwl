import { Router } from 'express';
import { z } from 'zod';
import { SqliteDb } from '../../db/client';
import { Errors } from '../../errors';
import { asyncHandler } from '../../middleware/errorHandler';
import { RecommendationsService } from './service';

const homeQuerySchema = z.object({
  includeExternal: z.enum(['true', 'false']).default('true'),
});

const radioQuerySchema = z.object({
  trackId: z.string().min(1).optional(),
  artistId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  includeExternal: z.enum(['true', 'false']).default('true'),
});

export function createRecommendationsRouter(
  db: SqliteDb,
  recommendations: RecommendationsService
) {
  const router = Router();

  router.get(
    '/home',
    asyncHandler(async (req, res) => {
      const q = homeQuerySchema.parse(req.query);
      const data = await recommendations.getHome(req.user!.id, q.includeExternal === 'true');
      res.json(data);
    })
  );

  router.get(
    '/radio',
    asyncHandler(async (req, res) => {
      const q = radioQuerySchema.parse(req.query);
      const data = await recommendations.getRadio(req.user!.id, {
        trackId: q.trackId,
        artistId: q.artistId,
        limit: q.limit,
        includeExternal: q.includeExternal === 'true',
      });
      res.json(data);
    })
  );

  router.get(
    '/similar-artists/:artistId',
    asyncHandler(async (req, res) => {
      const artistId = String(req.params.artistId);
      const exists = db.prepare('SELECT id FROM artists WHERE id = ?').get(artistId);
      if (!exists) throw Errors.notFound('Artist not found');
      const data = await recommendations.getSimilarArtists(artistId);
      res.json(data);
    })
  );

  return router;
}

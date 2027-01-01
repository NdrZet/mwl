import fs from 'fs';
import path from 'path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { AppConfig } from './config';
import { SqliteDb } from './db/client';
import { createAuthMiddleware, requireAdminCsrf, requireRole } from './middleware/auth';
import { errorHandler } from './middleware/errorHandler';
import { createAdminRouter } from './modules/admin/router';
import { LibraryScanner } from './modules/admin/scanner';
import { createAuthRouter } from './modules/auth/router';
import { createDiscoverRouter } from './modules/discover/router';
import { DiscoverService } from './modules/discover/service';
import { createLibraryRouter } from './modules/library/router';
import { createMediaRouter } from './modules/media/router';
import { AudioAnalyzerService } from './modules/recommendations/audioAnalyzer';
import { MetadataEnrichmentService } from './modules/recommendations/enrichment';
import { RecMaterializer } from './modules/recommendations/materializer';
import { createRecommendationsRouter } from './modules/recommendations/router';
import { RecommendationsService } from './modules/recommendations/service';
import {
  createPlayEventsLimiter,
  createRecordPlayHandler,
  createUserRouter,
  UserActivityEvent,
} from './modules/user/router';

function resolveAdminDir(): string {
  const fromDist = path.resolve(__dirname, '..', '..', 'public', 'admin');
  if (fs.existsSync(fromDist)) return fromDist;
  return path.resolve(__dirname, '..', 'public', 'admin');
}

function readRecommendationWatermark(db: SqliteDb): string {
  try {
    const row = db
      .prepare(`
        SELECT
          (SELECT COALESCE(MAX(id), 0) FROM play_events) AS max_play_id,
          (SELECT COUNT(*) FROM likes) AS likes_cnt,
          (SELECT COUNT(*) FROM playlist_tracks) AS pl_tracks_cnt,
          (SELECT COUNT(*) FROM tracks WHERE is_available = 1) AS avail_tracks_cnt,
          (SELECT COALESCE(MAX(updated_at), '') FROM tracks) AS max_track_updated,
          (SELECT COUNT(*) FROM track_stats_global) AS stats_cnt
      `)
      .get() as {
      max_play_id: number;
      likes_cnt: number;
      pl_tracks_cnt: number;
      avail_tracks_cnt: number;
      max_track_updated: string;
      stats_cnt: number;
    };
    return [
      row.max_play_id,
      row.likes_cnt,
      row.pl_tracks_cnt,
      row.avail_tracks_cnt,
      row.max_track_updated,
      row.stats_cnt,
    ].join('|');
  } catch {
    return '';
  }
}

export function createApp(config: AppConfig, db: SqliteDb) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'blob:'],
          fontSrc: ["'self'", 'data:'],
          connectSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
        },
      },
    })
  );
  app.use(
    cors(
      config.allowedOrigins.length > 0
        ? { origin: config.allowedOrigins, credentials: true }
        : { origin: false }
    )
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/health/live', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/health/ready', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  const requireAuth = createAuthMiddleware(config, db);
  const scanner = new LibraryScanner(config, db);
  const discover = new DiscoverService(config, db, scanner);
  const materializer = new RecMaterializer(db);
  const enrichment = new MetadataEnrichmentService(db, config);
  const audioAnalyzer = new AudioAnalyzerService(db, config);
  const recommendations = new RecommendationsService(db, discover, {
    config,
    materializer,
    enrichment,
    audioAnalyzer,
  });
  const playEventsLimiter = createPlayEventsLimiter(config);

  const onUserActivity = (userId: string, event: UserActivityEvent) => {
    recommendations.onUserActivity(userId, event);
  };

  const v1 = express.Router();
  v1.use('/auth', createAuthRouter(config, db, requireAuth));
  v1.use('/', requireAuth, createLibraryRouter(config, db, discover, onUserActivity));
  v1.use('/', requireAuth, createMediaRouter(config, db, discover));
  v1.use('/me', requireAuth, createUserRouter(db, config, onUserActivity));
  v1.post(
    '/user/play-events',
    requireAuth,
    playEventsLimiter,
    createRecordPlayHandler(db, onUserActivity)
  );
  v1.use('/recommendations', requireAuth, createRecommendationsRouter(db, recommendations, config));
  v1.use('/discover', requireAuth, createDiscoverRouter(config, db, discover));
  v1.use(
    '/admin',
    requireAuth,
    requireRole('admin'),
    requireAdminCsrf(config),
    createAdminRouter(config, db, scanner, recommendations)
  );

  app.use('/api/v1', v1);

  const adminDir = resolveAdminDir();
  if (fs.existsSync(adminDir)) {
    app.use('/admin', express.static(adminDir));
  }

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  app.use(errorHandler);

  let maintenanceTimer: ReturnType<typeof setInterval> | null = null;
  let lastWatermark = readRecommendationWatermark(db);

  const runPeriodicMaintenance = () => {
    try {
      if (!db.open) return;
      const nowIso = new Date().toISOString();
      db.prepare('DELETE FROM external_cache WHERE expires_at <= ?').run(nowIso);
      db.prepare('DELETE FROM rec_home_cache WHERE expires_at <= ?').run(nowIso);
      try {
        enrichment.relinkLocalArtists();
      } catch (err) {
        console.warn('[RecMaintenance] relinkLocalArtists failed:', (err as Error).message);
      }

      const currentWatermark = readRecommendationWatermark(db);
      const statsCount = (
        db.prepare('SELECT COUNT(*) AS cnt FROM track_stats_global').get() as { cnt: number }
      ).cnt;
      const availableTracks = (
        db.prepare('SELECT COUNT(*) AS cnt FROM tracks WHERE is_available = 1').get() as {
          cnt: number;
        }
      ).cnt;

      const needsRefresh =
        availableTracks > 0 && (currentWatermark !== lastWatermark || statsCount === 0);
      if (needsRefresh) {
        lastWatermark = currentWatermark;
        recommendations.startRebuildJob({ force: false });
      }
    } catch (err) {
      console.warn('[RecMaintenance] periodic cycle failed:', (err as Error).message);
    }
  };

  if (config.recRebuildIntervalMinutes > 0) {
    const intervalMs = config.recRebuildIntervalMinutes * 60_000;
    maintenanceTimer = setInterval(runPeriodicMaintenance, intervalMs);
    maintenanceTimer.unref();
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (maintenanceTimer) {
      clearInterval(maintenanceTimer);
      maintenanceTimer = null;
    }
    try {
      recommendations.dispose();
    } catch {
      // Ignore shutdown errors.
    }
    try {
      materializer.dispose();
    } catch {
      // Ignore shutdown errors.
    }
    try {
      enrichment.dispose();
    } catch {
      // Ignore shutdown errors.
    }
    try {
      audioAnalyzer.dispose();
    } catch {
      // Ignore shutdown errors.
    }
  };

  app.locals.dispose = dispose;

  return {
    app,
    scanner,
    discover,
    recommendations,
    materializer,
    enrichment,
    audioAnalyzer,
    dispose,
  };
}

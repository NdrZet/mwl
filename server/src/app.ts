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
import { createRecommendationsRouter } from './modules/recommendations/router';
import { RecommendationsService } from './modules/recommendations/service';
import { createPlayEventsLimiter, createRecordPlayHandler, createUserRouter } from './modules/user/router';

function resolveAdminDir(): string {
  const fromDist = path.resolve(__dirname, '..', '..', 'public', 'admin');
  if (fs.existsSync(fromDist)) return fromDist;
  return path.resolve(__dirname, '..', 'public', 'admin');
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
  const recommendations = new RecommendationsService(db, discover);
  const playEventsLimiter = createPlayEventsLimiter(config);

  const v1 = express.Router();
  v1.use('/auth', createAuthRouter(config, db, requireAuth));
  v1.use('/', requireAuth, createLibraryRouter(config, db, discover));
  v1.use('/', requireAuth, createMediaRouter(config, db, discover));
  v1.use('/me', requireAuth, createUserRouter(db, config));
  v1.post('/user/play-events', requireAuth, playEventsLimiter, createRecordPlayHandler(db));
  v1.use('/recommendations', requireAuth, createRecommendationsRouter(db, recommendations));
  v1.use('/discover', requireAuth, createDiscoverRouter(config, db, discover));
  v1.use(
    '/admin',
    requireAuth,
    requireRole('admin'),
    requireAdminCsrf(config),
    createAdminRouter(config, db, scanner)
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

  return { app, scanner, discover, recommendations };
}

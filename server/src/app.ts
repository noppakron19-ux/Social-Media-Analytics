import express, { ErrorRequestHandler } from 'express';
import { env } from './config/env.js';
import { healthRouter } from './routes/health.routes.js';
import { categoriesRouter } from './routes/categories.routes.js';
import { postsRouter } from './routes/posts.routes.js';
import { dashboardRouter } from './routes/dashboard.routes.js';
import { topicsRouter } from './routes/topics.routes.js';
import { reportsRouter } from './routes/reports.routes.js';
import { createManualSyncRouter, isMutationOriginAllowed } from './routes/sync.routes.js';
import { createDefaultManualSyncManager } from './sync/manualSyncManager.js';

export const app = express();

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && env.corsOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  }

  if (req.method === 'OPTIONS') {
    res.sendStatus(origin && env.corsOrigins.includes(origin) ? 204 : 403);
    return;
  }

  next();
});

app.use('/api/v1/health', healthRouter);
app.use('/api/v1/categories', categoriesRouter);
app.use('/api/v1/posts', postsRouter);
app.use('/api/v1/dashboard', dashboardRouter);
app.use('/api/v1/topics', topicsRouter);
app.use('/api/v1/reports', reportsRouter);
app.use('/api/v1/sync/manual', createManualSyncRouter(createDefaultManualSyncManager(), {
  isOriginAllowed: (origin) => isMutationOriginAllowed(origin, env.corsOrigins, env.nodeEnv),
}));

app.use((_req, res) => {
  res.status(404).json({
    success: false,
    error: { code: 'NOT_FOUND', message: 'Route not found.' },
  });
});

const errorHandler: ErrorRequestHandler = (_error, _req, res, _next) => {
  res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' },
  });
};
app.use(errorHandler);

import { Router } from 'express';
import { pool } from '../db/pool.js';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  try {
    await pool.query('SELECT 1;');
    res.status(200).json({
      success: true,
      data: { api: 'ok', database: 'connected' },
    });
  } catch {
    // Never expose database driver errors, host details, or credentials.
    res.status(503).json({
      success: false,
      error: {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database is unavailable.',
      },
    });
  }
});

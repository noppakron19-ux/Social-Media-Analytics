import { Pool } from 'pg';
import { env } from '../config/env.js';

export const pool = new Pool({
  host: env.pg.host,
  port: env.pg.port,
  database: env.pg.database,
  user: env.pg.user,
  password: env.pg.password,
  ssl: env.pg.sslMode === 'disable' ? false : { rejectUnauthorized: true },
  max: 10,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  application_name: 'social-media-analytics-api',
});

pool.on('error', (error: NodeJS.ErrnoException) => {
  // Error code only: driver messages can contain connection details.
  console.error('[database] idle pool client error', {
    code: error.code ?? 'UNKNOWN',
  });
});

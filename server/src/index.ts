import { app } from './app.js';
import { env } from './config/env.js';
import { pool } from './db/pool.js';

const server = app.listen(env.port, '127.0.0.1', () => {
  console.info(`Backend listening on http://127.0.0.1:${env.port}`);
});

let isClosing = false;
async function shutdown(signal: string) {
  if (isClosing) return;
  isClosing = true;
  console.info(`Received ${signal}; shutting down backend.`);

  server.close(async () => {
    try {
      await pool.end();
      process.exitCode = 0;
    } catch {
      console.error('[database] pool shutdown failed');
      process.exitCode = 1;
    }
  });
}

process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

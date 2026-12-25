import { config as loadDotEnv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReadOnlyMetaProbe } from './readOnlyProbe.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
loadDotEnv({ path: resolve(currentDir, '../../.env'), quiet: true });

process.exitCode = await runReadOnlyMetaProbe();

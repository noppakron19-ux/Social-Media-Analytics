import { config as loadDotEnv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPageTokenAcquisitionCli } from './pageTokenAcquisition.js';

const currentDir = dirname(fileURLToPath(import.meta.url));
const envPath = resolve(currentDir, '../../.env');
loadDotEnv({ path: envPath, quiet: true });

process.exitCode = await runPageTokenAcquisitionCli({ envFilePath: envPath });

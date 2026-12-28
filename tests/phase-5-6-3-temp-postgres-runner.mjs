import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pg from 'pg';

const { Client } = pg;
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const testFile = path.join(projectRoot, 'tests', 'phase-5-6-3-temp-postgres-smoke.test.mjs');
const RUN_LABEL = 'phase-5-6-3-temp-postgres';
const RUN_ID_LABEL = 'phase-5-6-3-run-id';

const runId = randomBytes(6).toString('hex');
const containerName = `social-analytics-pg-test-${runId}`;
const databaseName = `social_analytics_test_${runId}`;
const databaseUser = `social_test_${runId}`;
const databasePassword = `synthetic_${randomBytes(24).toString('hex')}`;
let containerId = null;

function sanitize(value) {
  return String(value ?? '')
    .split(databasePassword).join('[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

function docker(args, options = {}) {
  return spawnSync('docker', args, {
    encoding: 'utf8',
    windowsHide: true,
    ...options,
  });
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function preflightDocker() {
  const serverVersion = docker(['version', '--format', '{{.Server.Version}}']);
  if (serverVersion.status !== 0) {
    throw new Error(`Docker daemon unavailable: ${sanitize(serverVersion.stderr || serverVersion.stdout)}`);
  }
  const engineVersion = serverVersion.stdout.trim();
  if (!engineVersion) throw new Error('Docker returned no engine version.');

  const image = docker(['image', 'inspect', 'postgres:16', '--format', '{{.Id}}']);
  if (image.status !== 0 || !image.stdout.trim()) {
    throw new Error('Local postgres:16 image is unavailable; refusing to pull or use any other PostgreSQL instance.');
  }
  console.log(`Docker preflight: PASS (Engine ${engineVersion})`);
  console.log('PostgreSQL image: postgres:16 (local image present)');
}

function inspectContainer(reference) {
  const result = docker(['inspect', '--format', '{{json .}}', reference]);
  if (result.status !== 0) {
    return { exists: false, error: `${result.stderr}${result.stdout}` };
  }
  try {
    return { exists: true, data: JSON.parse(result.stdout) };
  } catch {
    throw new Error('Docker inspect returned unreadable container metadata.');
  }
}

function verifyOwnedContainer(data) {
  if (!data || typeof data !== 'object') throw new Error('Missing container metadata.');
  if (containerId && data.Id !== containerId) {
    throw new Error('Container ID does not match the temporary container created by this run.');
  }
  if (data.Name !== `/${containerName}`) {
    throw new Error('Container name does not match the temporary container name for this run.');
  }
  const labels = data.Config?.Labels ?? {};
  if (labels[RUN_LABEL] !== 'true' || labels[RUN_ID_LABEL] !== runId) {
    throw new Error('Container ownership labels do not match this run; refusing cleanup.');
  }
  const volumeMounts = (data.Mounts ?? []).filter((mount) => mount.Type === 'volume');
  if (volumeMounts.length > 0) {
    throw new Error('Temporary container unexpectedly has a persistent volume mount.');
  }
  const bindings = data.NetworkSettings?.Ports?.['5432/tcp'] ?? [];
  if (
    bindings.length !== 1 ||
    bindings[0].HostIp !== '127.0.0.1' ||
    !/^\d+$/.test(String(bindings[0].HostPort ?? ''))
  ) {
    throw new Error('Temporary PostgreSQL port binding is not loopback-only.');
  }
  const hostPort = Number(bindings[0].HostPort);
  if (!Number.isSafeInteger(hostPort) || hostPort < 1 || hostPort > 65535) {
    throw new Error('Temporary PostgreSQL host port is invalid.');
  }
  return { hostPort };
}

async function waitForPostgres(hostPort) {
  const deadline = Date.now() + 60_000;
  let lastErrorCode = 'CONNECTION_FAILED';
  while (Date.now() < deadline) {
    const client = new Client({
      host: '127.0.0.1',
      port: hostPort,
      database: databaseName,
      user: databaseUser,
      password: databasePassword,
      connectionTimeoutMillis: 2_000,
      application_name: 'phase-5-6-3-readiness-check',
    });
    let connected = false;
    try {
      await client.connect();
      connected = true;
      const result = await client.query(
        `SELECT current_database() AS database,
                current_user AS user_name,
                current_setting('server_version_num') AS server_version_num`
      );
      const row = result.rows[0];
      if (row.database !== databaseName || row.user_name !== databaseUser) {
        throw new Error('Readiness database identity check failed.');
      }
      const versionNum = Number(row.server_version_num);
      if (!Number.isSafeInteger(versionNum) || versionNum < 160000 || versionNum >= 170000) {
        throw new Error(`Expected PostgreSQL 16, got server_version_num=${row.server_version_num}.`);
      }
      await client.end();
      return { versionNum };
    } catch (error) {
      await client.end().catch(() => {});
      if (connected) throw error;
      lastErrorCode = error && typeof error.code === 'string' ? error.code : 'CONNECTION_FAILED';
    }
    await sleep(300);
  }
  throw new Error(`Temporary PostgreSQL did not become ready (last error code: ${lastErrorCode}).`);
}

function cleanupOwnedContainer() {
  const reference = containerId ?? containerName;
  const inspected = inspectContainer(reference);
  if (!inspected.exists) {
    if (/no such (container|object)/i.test(inspected.error)) {
      return containerId
        ? 'temporary container already absent (auto-removed)'
        : 'no temporary container created';
    }
    throw new Error('Could not verify temporary container identity; refusing cleanup.');
  }
  verifyOwnedContainer(inspected.data);
  const remove = docker(['rm', '--force', '--volumes', inspected.data.Id]);
  if (remove.status !== 0) {
    throw new Error(`Removal of verified temporary container failed: ${sanitize(remove.stderr || remove.stdout)}`);
  }
  const after = docker(['inspect', '--format', '{{.Id}}', inspected.data.Id]);
  if (after.status === 0) {
    throw new Error('Temporary container still exists after removal.');
  }
  if (!/no such (container|object)/i.test(`${after.stderr}${after.stdout}`)) {
    throw new Error('Could not confirm temporary container removal.');
  }
  return `removed verified container ${inspected.data.Id.slice(0, 12)} (no persistent volumes)`;
}

async function main() {
  let testExitCode = 1;
  try {
    preflightDocker();

    const start = docker([
      'run',
      '--detach',
      '--rm',
      '--pull=never',
      '--name', containerName,
      '--label', `${RUN_LABEL}=true`,
      '--label', `${RUN_ID_LABEL}=${runId}`,
      '--publish', '127.0.0.1::5432',
      '--tmpfs', '/var/lib/postgresql/data:rw,size=128m',
      '--env', `POSTGRES_USER=${databaseUser}`,
      '--env', `POSTGRES_PASSWORD=${databasePassword}`,
      '--env', `POSTGRES_DB=${databaseName}`,
      'postgres:16',
    ]);
    if (start.status !== 0) {
      throw new Error(`Temporary PostgreSQL container start failed: ${sanitize(start.stderr || start.stdout)}`);
    }
    containerId = start.stdout.trim();
    if (!/^[0-9a-f]{64}$/.test(containerId)) {
      containerId = null;
      throw new Error('Docker did not return a valid temporary container ID.');
    }

    const inspected = inspectContainer(containerId);
    if (!inspected.exists) throw new Error('Started temporary container could not be inspected.');
    const { hostPort } = verifyOwnedContainer(inspected.data);
    console.log(`Temporary container: ${containerName} (${containerId.slice(0, 12)})`);
    console.log(`Temporary database: ${databaseName} (synthetic credentials, not displayed)`);
    console.log(`Loopback binding: 127.0.0.1:${hostPort}`);
    console.log('Isolation check: PASS (loopback-only port, tmpfs data, no volume mount, verified labels)');

    const readiness = await waitForPostgres(hostPort);
    console.log(`PostgreSQL version verification: PASS (server_version_num=${readiness.versionNum}, major=16)`);
    console.log('Database identity verification: PASS before test SQL');

    const childEnv = {
      ...process.env,
      PHASE_5_6_3_TEST_PG_ENABLED: '1',
      PHASE_5_6_3_TEST_PG_HOST: '127.0.0.1',
      PHASE_5_6_3_TEST_PG_PORT: String(hostPort),
      PHASE_5_6_3_TEST_PG_DATABASE: databaseName,
      PHASE_5_6_3_TEST_PG_USER: databaseUser,
      PHASE_5_6_3_TEST_PG_PASSWORD: databasePassword,
      NODE_ENV: 'test',
    };
    for (const key of ['PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSSLMODE', 'PGSCHEMA']) {
      delete childEnv[key];
    }

    const testRun = spawnSync(process.execPath, ['--test', testFile], {
      cwd: projectRoot,
      env: childEnv,
      stdio: 'inherit',
      windowsHide: true,
    });
    testExitCode = testRun.status ?? 1;
  } catch (error) {
    console.error(`Temporary PostgreSQL verification failed: ${sanitize(error instanceof Error ? error.message : error)}`);
    testExitCode = 1;
  } finally {
    try {
      const cleanup = cleanupOwnedContainer();
      console.log(`Cleanup: ${cleanup}`);
      if (testExitCode === 0 && !cleanup.startsWith('removed') && !cleanup.startsWith('temporary')) {
        testExitCode = 1;
      }
    } catch (error) {
      console.error(`Cleanup refused/failed safely: ${sanitize(error instanceof Error ? error.message : error)}`);
      testExitCode = 1;
    }
  }
  return testExitCode;
}

process.exitCode = await main();

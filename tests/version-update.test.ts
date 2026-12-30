import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialStore, type Credentials } from '../src/auth/credentials.js';
import { runDoctor } from '../src/runtime/doctor.js';
import { result } from '../src/runtime/output.js';
import { ProfileStore } from '../src/runtime/profile.js';
import { compareSemver, evaluateCliUpdate, normalizeSemver } from '../src/runtime/version.js';

const execute = promisify(execFile);
const standaloneEntry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const marketEntry = fileURLToPath(new URL('../build/mc-work/dist/main.js', import.meta.url));
const dirs: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) server.close();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'mmos-ver-'));
  dirs.push(dir);
  return dir;
}

async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

function memoryStore(directory: string, profile: string, origin: string, initial: Credentials | null) {
  let state = initial ? JSON.stringify(initial) : null;
  return new CredentialStore(directory, profile, origin, {
    backend: {
      id: 'memory',
      name: 'Memory Test Store',
      location: join(directory, 'memory.credentials.json'),
      async load() { return state; },
      async save(value) { state = value; },
      async clear() { state = null; },
    },
  });
}

describe('server-driven CLI version update detection', () => {
  it('validates semver strings strictly and compares release and prerelease versions', () => {
    expect(normalizeSemver('0.2.6')).toBe('0.2.6');
    expect(normalizeSemver('v1.2.3-beta.1')).toBe('1.2.3-beta.1');
    expect(normalizeSemver('01.2.3')).toBeNull();
    expect(normalizeSemver('not-a-version')).toBeNull();
    expect(normalizeSemver('1.2.3\r\ninjected')).toBeNull();

    expect(compareSemver('0.2.6', '0.2.7')).toBe(-1);
    expect(compareSemver('0.2.6', '0.2.6')).toBe(0);
    expect(compareSemver('0.2.10', '0.2.9')).toBe(1);
    expect(compareSemver('0.2.7-rc.1', '0.2.7')).toBe(-1);
    expect(compareSemver('0.2.7-alpha.2', '0.2.7-alpha.10')).toBe(-1);
  });

  it('evaluates unknown, up_to_date, update_available, and update_required policies for market and standalone channels', () => {
    expect(evaluateCliUpdate('0.2.6', 'market')).toMatchObject({
      current_version: '0.2.6',
      latest_version: null,
      min_version: null,
      update_available: null,
      update_required: false,
      status: 'unknown',
      source: 'none',
      channel: 'mc-work-market',
    });

    const availMarket = evaluateCliUpdate('0.2.6', 'market', { latest_version: '0.2.7', min_version: '0.2.5' });
    expect(availMarket).toMatchObject({
      latest_version: '0.2.7',
      min_version: '0.2.5',
      update_available: true,
      update_required: false,
      status: 'update_available',
      source: 'server',
      channel: 'mc-work-market',
    });
    expect(availMarket.hint).toContain('0.2.7');
    expect(availMarket.hint).toContain('沐晨市场');

    const reqStandalone = evaluateCliUpdate('0.2.6', 'standalone', { latest_version: '0.3.0', min_version: '0.2.8' });
    expect(reqStandalone).toMatchObject({
      update_available: true,
      update_required: true,
      status: 'update_required',
      channel: 'npm',
    });
    expect(reqStandalone.hint).toContain('低于服务端最低要求 0.2.8');
    expect(reqStandalone.hint).toContain('0.3.0');

    const latest = evaluateCliUpdate('0.2.6', 'market', { latest_version: '0.2.6', min_version: '0.2.4' });
    expect(latest).toMatchObject({
      update_available: false,
      update_required: false,
      status: 'up_to_date',
      source: 'server',
    });
  });

  it('detects server update headers even on unauthenticated 401 doctor probe and sends CLI version headers', async () => {
    const receivedHeaders: Array<{ version?: string; distribution?: string }> = [];
    const origin = await startServer((req, res) => {
      receivedHeaders.push({
        version: req.headers['x-mmos-cli-version'] as string | undefined,
        distribution: req.headers['x-mmos-cli-distribution'] as string | undefined,
      });
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'X-MMOS-CLI-Latest-Version': '99.1.0',
        'X-MMOS-CLI-Min-Version': '99.0.0',
      });
      res.end(JSON.stringify({
        ...result(null),
        ok: false,
        error: { type: 'authorization', code: 'AUTHENTICATION_REQUIRED', retryable: false, hint: 'Login required' },
      }));
    });
    const dir = await makeTempDir();
    await writeFile(join(dir, 'profiles.json'), JSON.stringify({ active: 'work', profiles: { work: { origin } } }));

    const marketDoctor = await execute(process.execPath, [marketEntry, 'doctor'], {
      env: { ...process.env, MMOS_CLI_HOME: dir },
    });
    const marketBody = JSON.parse(marketDoctor.stdout);
    expect(marketBody.ok).toBe(true);
    expect(marketBody.data.auth).toMatchObject({ authenticated: false, status: 'unauthenticated' });
    expect(marketBody.data.connectivity).toMatchObject({ reachable: true, cli_status: 'enabled', http_status: 401 });
    expect(marketBody.data.update).toMatchObject({
      latest_version: '99.1.0',
      min_version: '99.0.0',
      update_available: true,
      update_required: true,
      status: 'update_required',
      source: 'server',
      channel: 'mc-work-market',
    });
    expect(marketBody.data.update.hint).toContain('沐晨市场');

    const standaloneDoctor = await execute(process.execPath, [standaloneEntry, 'doctor'], {
      env: { ...process.env, MMOS_CLI_HOME: dir },
    });
    const standaloneBody = JSON.parse(standaloneDoctor.stdout);
    expect(standaloneBody.data.update).toMatchObject({
      status: 'update_required',
      channel: 'npm',
    });

    expect(receivedHeaders).toEqual([
      { version: marketBody.data.cli_version, distribution: 'market' },
      { version: standaloneBody.data.cli_version, distribution: 'standalone' },
    ]);
  });

  it('reads latest_cli_version / min_cli_version from authenticated /session JSON body when headers are absent', async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result({
        instance_id: 'inst-1',
        grant_id: 'grant-1',
        latest_cli_version: '0.2.9',
        min_cli_version: '0.2.4',
      })));
    });
    const dir = await makeTempDir();
    const profiles = new ProfileStore(dir);
    await profiles.add('work', origin);
    const future = new Date(Date.now() + 120_000).toISOString();

    const report = await runDoctor({
      profiles,
      cliVersion: '0.2.6',
      createStore: (d, name, o) => memoryStore(d, name, o, {
        origin: o,
        instance_id: 'inst-1',
        tokens: {
          instance_id: 'inst-1',
          grant_id: 'grant-1',
          access_token: 'live-access',
          refresh_token: 'live-refresh',
          access_expires_at: future,
          refresh_expires_at: future,
          grant_expires_at: future,
        },
      }),
    });
    expect(report.data?.auth).toMatchObject({ authenticated: true, status: 'authenticated' });
    expect(report.data?.update).toMatchObject({
      current_version: '0.2.6',
      latest_version: '0.2.9',
      min_version: '0.2.4',
      update_available: true,
      update_required: false,
      status: 'update_available',
      source: 'server',
    });
  });

  it('ignores malformed server version headers safely and reports unknown status', async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(401, {
        'Content-Type': 'application/json',
        'X-MMOS-CLI-Latest-Version': 'not-semver',
        'X-MMOS-CLI-Min-Version': '99999999999999999999999.0.0',
      });
      res.end(JSON.stringify({
        ...result(null),
        ok: false,
        error: { type: 'authorization', code: 'AUTHENTICATION_REQUIRED', retryable: false, hint: 'Login required' },
      }));
    });
    const dir = await makeTempDir();
    const profiles = new ProfileStore(dir);
    await profiles.add('work', origin);

    const report = await runDoctor({
      profiles,
      cliVersion: '0.2.6',
      createStore: (d, name, o) => memoryStore(d, name, o, null),
    });
    expect(report.data?.update).toMatchObject({
      latest_version: null,
      min_version: null,
      update_available: null,
      update_required: false,
      status: 'unknown',
      source: 'none',
    });
  });
});

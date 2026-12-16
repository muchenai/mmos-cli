import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialStore, type Credentials } from '../src/auth/credentials.js';
import { runDoctor } from '../src/runtime/doctor.js';
import { result } from '../src/runtime/output.js';
import { ProfileStore } from '../src/runtime/profile.js';

const execute = promisify(execFile);
const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const dirs: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) server.close();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'mmos-doctor-'));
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

async function runCli(directory: string, argv: string[]) {
  try {
    return { ...(await execute(process.execPath, [entry, ...argv], { env: { ...process.env, MMOS_CLI_HOME: directory } })), code: 0 };
  } catch (error) {
    return error as { stdout: string; stderr: string; code: number };
  }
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

describe('doctor diagnostics (unauthenticated & authenticated)', () => {
  it('completes full diagnostics when unauthenticated and server CLI switch is enabled (401 probe)', async () => {
    const requests: Array<{ method?: string; url?: string; auth?: string }> = [];
    const origin = await startServer((req, res) => {
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...result(null),
        ok: false,
        error: { type: 'authorization', code: 'AUTHENTICATION_REQUIRED', retryable: false, hint: 'Bearer token required' },
      }));
    });
    const dir = await makeTempDir();
    await new ProfileStore(dir).add('work', origin);

    const response = await runCli(dir, ['doctor']);
    expect(response.code).toBe(0);
    expect(response.stderr).toBe('');
    const body = JSON.parse(response.stdout);
    expect(body).toMatchObject({
      ok: true,
      data: {
        profile: 'work',
        origin,
        distribution: 'standalone',
        node: process.versions.node,
        auth: {
          authenticated: false,
          status: 'unauthenticated',
          code: 'LOGIN_REQUIRED',
        },
        connectivity: {
          reachable: true,
          cli_status: 'enabled',
          cli_enabled: true,
          http_status: 401,
          endpoint: '/api/v1/iam/cli/session',
        },
        session: null,
      },
      meta: { contract_version: '1' },
    });
    expect(typeof body.data.cli_version).toBe('string');
    expect(body.data.cli_version.length).toBeGreaterThan(0);
    expect(requests).toEqual([{ method: 'GET', url: '/api/v1/iam/cli/session', auth: undefined }]);
  });

  it('reports CLI disabled when unauthenticated doctor receives HTTP 503 CLI_UNAVAILABLE', async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...result(null),
        ok: false,
        error: { type: 'availability', code: 'CLI_UNAVAILABLE', retryable: false, hint: 'Request rejected' },
      }));
    });
    const dir = await makeTempDir();
    await new ProfileStore(dir).add('work', origin);

    const response = await runCli(dir, ['doctor']);
    expect(response.code).toBe(0);
    const body = JSON.parse(response.stdout);
    expect(body.ok).toBe(true);
    expect(body.data.auth).toMatchObject({ authenticated: false, status: 'unauthenticated', code: 'LOGIN_REQUIRED' });
    expect(body.data.connectivity).toMatchObject({
      reachable: true,
      cli_status: 'disabled',
      cli_enabled: false,
      http_status: 503,
      error_code: 'CLI_UNAVAILABLE',
    });
    expect(body.data.connectivity.hint).toContain('503');
    expect(body.data.connectivity.hint).toContain('CLI 开关未开启');
  });

  it('reports gateway/CSRF block when unauthenticated doctor receives non-JSON HTTP 403', async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>403 Forbidden</title></head><body><h1>Forbidden (403)</h1><p>CSRF verification failed.</p></body></html>');
    });
    const dir = await makeTempDir();
    await new ProfileStore(dir).add('work', origin);

    const response = await runCli(dir, ['doctor']);
    expect(response.code).toBe(0);
    const body = JSON.parse(response.stdout);
    expect(body.ok).toBe(true);
    expect(body.data.auth).toMatchObject({ authenticated: false, status: 'unauthenticated' });
    expect(body.data.connectivity).toMatchObject({
      reachable: true,
      cli_status: 'blocked',
      cli_enabled: null,
      http_status: 403,
      error_code: 'CSRF_REJECTED',
    });
    expect(body.data.connectivity.response_summary).toContain('CSRF verification failed');
    expect(body.data.connectivity.response_summary).not.toContain('<html>');
  });

  it('reports unreachable server without crashing when target port is closed', async () => {
    const server = createServer((_req, res) => res.end());
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>(resolve => server.close(() => resolve()));

    const dir = await makeTempDir();
    const profiles = new ProfileStore(dir);
    await profiles.add('down', `http://127.0.0.1:${port}`);

    const report = await runDoctor({
      profiles,
      cliVersion: '0.2.5',
      createStore: (d, name, origin) => memoryStore(d, name, origin, null),
    });
    expect(report.ok).toBe(true);
    expect(report.data?.auth).toMatchObject({ authenticated: false, status: 'unauthenticated' });
    expect(report.data?.connectivity).toMatchObject({
      reachable: false,
      cli_status: 'unreachable',
      cli_enabled: null,
      error_code: 'TRANSPORT_ERROR',
    });
  });

  it('reports unconfigured profile gracefully when standalone home has no profile yet', async () => {
    const dir = await makeTempDir();
    const response = await runCli(dir, ['doctor']);
    expect(response.code).toBe(0);
    const body = JSON.parse(response.stdout);
    expect(body).toMatchObject({
      ok: true,
      data: {
        profile: null,
        origin: null,
        auth: { authenticated: false, status: 'unconfigured', code: 'PROFILE_REQUIRED' },
        connectivity: { reachable: null, cli_status: 'skipped', cli_enabled: null },
        session: null,
      },
    });
    expect(await readdir(dir)).toEqual([]);
  });

  it('distinguishes pending authorization, revoked grant, and authenticated live session', async () => {
    let mode: 'unauth' | 'auth' = 'unauth';
    const origin = await startServer((req, res) => {
      if (mode === 'auth' && req.headers.authorization === 'Bearer live-access') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result({ instance_id: 'inst-1', grant_id: 'grant-1', scopes: ['project:read'] })));
        return;
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...result(null),
        ok: false,
        error: { type: 'authorization', code: 'AUTHENTICATION_REQUIRED', retryable: false, hint: 'Unauthorized' },
      }));
    });
    const dir = await makeTempDir();
    const profiles = new ProfileStore(dir);
    await profiles.add('work', origin);
    const future = new Date(Date.now() + 120_000).toISOString();

    const pendingReport = await runDoctor({
      profiles,
      cliVersion: '0.2.5',
      createStore: (d, name, o) => memoryStore(d, name, o, {
        origin: o,
        instance_id: 'inst-1',
        pending: {
          id: 'req-1',
          instance_id: 'inst-1',
          device_secret: 'secret',
          interval: 2,
          verification_code: 'CODE',
          verification_uri: '/cli/authorize',
          expires_at: future,
          device_name: 'cli',
          scopes: ['project:read'],
          status: 'PENDING',
          object_scope: 'all',
        },
      }),
    });
    expect(pendingReport.data?.auth).toMatchObject({ authenticated: false, status: 'pending_authorization' });
    expect(pendingReport.data?.connectivity).toMatchObject({ reachable: true, cli_status: 'enabled', cli_enabled: true });
    expect(JSON.stringify(pendingReport)).not.toContain('secret');

    const revokedReport = await runDoctor({
      profiles,
      cliVersion: '0.2.5',
      createStore: (d, name, o) => memoryStore(d, name, o, {
        origin: o,
        instance_id: 'inst-1',
        tokens: {
          instance_id: 'inst-1',
          grant_id: 'grant-1',
          access_token: 'revoked-access',
          refresh_token: 'revoked-refresh',
          access_expires_at: future,
          refresh_expires_at: future,
          grant_expires_at: future,
        },
      }),
    });
    expect(revokedReport.data?.auth).toMatchObject({
      authenticated: false,
      status: 'expired_or_revoked',
      code: 'AUTHENTICATION_REQUIRED',
    });
    expect(revokedReport.data?.connectivity).toMatchObject({ reachable: true, cli_status: 'enabled', cli_enabled: true, http_status: 401 });

    mode = 'auth';
    const liveReport = await runDoctor({
      profiles,
      cliVersion: '0.2.5',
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
    expect(liveReport.ok).toBe(true);
    expect(liveReport.data).toMatchObject({
      profile: 'work',
      origin,
      cli_version: '0.2.5',
      secure_store: 'Memory Test Store',
      auth: { authenticated: true, status: 'authenticated' },
      connectivity: { reachable: true, cli_status: 'enabled', cli_enabled: true, http_status: 200 },
      session: { instance_id: 'inst-1', grant_id: 'grant-1', scopes: ['project:read'] },
    });
  });
});

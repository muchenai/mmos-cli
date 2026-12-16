import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { BUNDLED_SKILLS, commandSpec, manifest } from '../src/commands.js';
import { CredentialStore } from '../src/auth/credentials.js';
import { Session } from '../src/auth/session.js';
import { HttpClient } from '../src/runtime/http.js';
import { MarketCatalog, catalogHash } from '../src/runtime/catalog.js';
import { result } from '../src/runtime/output.js';

const execute = promisify(execFile);
const root = join(import.meta.dirname, '../build/mc-work');
const entry = join(root, 'dist/main.js');
const homes: string[] = [];
async function home() {
  const path = await mkdtemp(join(tmpdir(), 'mmos-market-'));
  homes.push(path);
  return path;
}
afterEach(async () => {
  for (const path of homes.splice(0)) await rm(path, { recursive: true, force: true });
});
function run(directory: string, ...args: string[]) {
  return execute(process.execPath, [entry, ...args], {
    cwd: directory, env: { ...process.env, MMOS_CLI_HOME: directory },
  });
}

it('installs as a self-contained MC Work CLI with an offline version probe and 19 guides', async () => {
  const directory = await home();
  const extension = JSON.parse(await readFile(join(root, 'muchen-extension.json'), 'utf8'));
  const guide = await readFile(join(root, 'SKILL.md'), 'utf8');
  expect(guide).toContain(`name: ${extension.name}\ndescription: ${extension.description}\n`);
  const pkg = JSON.parse(await readFile(join(import.meta.dirname, '../package.json'), 'utf8'));
  expect(extension.version).toBe(pkg.version);
  expect(extension).toMatchObject({ kind: 'cli', name: 'mmos-cli', cli: { command: 'mmos-cli', entry: 'dist/main.js' } });
  expect((await run(directory, '--version')).stdout.trim()).toBe(extension.version);
  const help = (await run(directory, '--help')).stdout;
  expect(help).toContain('schema sync');
  expect(help).toContain('settlement.receipt.create');
  const skills = JSON.parse((await run(directory, 'skills', 'list')).stdout).data.items;
  expect(skills).toHaveLength(19);
  expect(JSON.parse((await run(directory, 'skills', 'read', 'mmos-shared')).stdout).data.name).toBe('mmos-shared');
  expect(JSON.parse((await run(directory, 'scopes', 'list')).stdout).data.scopes).toHaveLength(manifest.scopes!.length);
  expect(await readdir(directory)).toEqual([]);
});

it('selects production on a fresh market install without writing settings or changing the standalone CLI', async () => {
  const directory = await home();
  const state = JSON.parse((await run(directory, 'profile', 'list')).stdout).data;
  expect(state).toEqual({ active: 'prod', profiles: { prod: { origin: 'https://mmos.muchenai.com' } } });
  await expect(run(directory, 'schema', '--list')).rejects.toMatchObject({
    code: 3, stdout: expect.stringContaining('SCHEMA_REQUIRED'),
  });
  await expect(run(directory, 'whoami', '--profile', 'typo')).rejects.toMatchObject({
    code: 2, stdout: expect.stringContaining('PROFILE_REQUIRED'),
  });
  expect(await readdir(directory)).toEqual([]);
  const standalone = await execute(process.execPath, [join(import.meta.dirname, '../dist/main.js'), 'profile', 'list'], {
    env: { ...process.env, MMOS_CLI_HOME: directory },
  });
  expect(JSON.parse(standalone.stdout).data).toEqual({ profiles: {} });
});

it('keeps the selected test environment on upgrade and supports switching to production without entering a URL', async () => {
  const directory = await home();
  const test = { origin: 'https://test.example.com' };
  const previous = JSON.stringify({ active: 'test', profiles: { test } });
  await writeFile(join(directory, 'profiles.json'), previous);
  const state = JSON.parse((await run(directory, 'profile', 'list')).stdout).data;
  expect(state).toEqual({ active: 'test', profiles: { test, prod: { origin: 'https://mmos.muchenai.com' } } });
  expect(await readFile(join(directory, 'profiles.json'), 'utf8')).toBe(previous);
  await run(directory, 'profile', 'use', 'prod');
  expect(JSON.parse((await run(directory, 'profile', 'list')).stdout).data.active).toBe('prod');
  await run(directory, 'profile', 'use', 'test');
  expect(JSON.parse((await run(directory, 'profile', 'list')).stdout).data.active).toBe('test');
});

it('never redirects an existing profile named prod to a different server', async () => {
  const directory = await home();
  const state = { active: 'prod', profiles: { prod: { origin: 'https://custom.example.com' } } };
  await writeFile(join(directory, 'profiles.json'), JSON.stringify(state));
  expect(JSON.parse((await run(directory, 'profile', 'list')).stdout).data).toEqual(state);
});

it('protects the built-in prod target and keeps the first explicitly added profile active', async () => {
  const directory = await home();
  const origin = 'https://test.example.com';
  await expect(run(directory, 'profile', 'add', 'prod', '--url', origin)).rejects.toMatchObject({
    code: 2, stdout: expect.stringContaining('PROFILE_TARGET_CHANGED'),
  });
  const added = await run(directory, 'profile', 'add', 'test', '--url', origin);
  expect(JSON.parse(added.stdout).data.active).toBe('test');
  await run(directory, 'profile', 'use', 'test');
  const saved = JSON.parse(await readFile(join(directory, 'profiles.json'), 'utf8'));
  expect(saved).toEqual({ active: 'test', profiles: { test: { origin } } });
});

it('rejects a malformed active selection before it can resolve to the built-in production profile', async () => {
  const directory = await home();
  const state = { active: ['prod'], profiles: { test: { origin: 'https://test.example.com' } } };
  await writeFile(join(directory, 'profiles.json'), JSON.stringify(state));
  await expect(run(directory, 'schema', '--list')).rejects.toMatchObject({
    code: 6, stdout: expect.stringContaining('LOCAL_STATE_INVALID'),
  });
});

it('does not turn a dangling profile selection into production access', async () => {
  const directory = await home();
  await writeFile(join(directory, 'profiles.json'), JSON.stringify({ active: 'prod', profiles: {} }));
  await expect(run(directory, 'whoami')).rejects.toMatchObject({
    code: 2, stdout: expect.stringContaining('PROFILE_REQUIRED'),
  });
});

it('binds each cached catalog to its origin and verifies the full command definition', async () => {
  const directory = await home();
  const original = commandSpec('project.get');
  const index = { ids: [original.command_id], sha256: catalogHash([original]), disabledHelp: '' };
  const one = new MarketCatalog(index, directory, 'work', 'https://one.example.com');
  const two = new MarketCatalog(index, directory, 'work', 'https://two.example.com');
  const origin = 'https://one.example.com';
  const session = new Session(new HttpClient(origin), new CredentialStore(directory, 'work', origin));
  const command = Object.fromEntries(Object.entries(original).reverse());
  const request = vi.spyOn(session, 'request').mockResolvedValue(result({
    contract_version: '1', commands: [{ command_id: 'new' }, command],
  }));
  await one.sync(session);
  expect(await one.read()).toEqual([command]);
  await expect(two.read()).rejects.toMatchObject({ code: 'SCHEMA_REQUIRED' });
  request.mockResolvedValue(result({ contract_version: '1', commands: [{ ...command, operation_revision: 'changed' }] }));
  await expect(one.sync(session)).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });
  expect(await one.read()).toEqual([command]);
});

it('accepts only explicitly reviewed earlier catalogs and reports the hash actually cached', async () => {
  const directory = await home();
  const current = commandSpec('project.get');
  const prior = { ...current, output_schema: { type: 'object', properties: {} } };
  const priorHash = catalogHash([prior]);
  const index = {
    ids: [current.command_id], sha256: catalogHash([current]), disabledHelp: '', compatibleSha256: [priorHash],
  };
  const origin = 'https://work.example.com';
  const cache = new MarketCatalog(index, directory, 'work', origin);
  const session = new Session(new HttpClient(origin), new CredentialStore(directory, 'work', origin));
  const request = vi.spyOn(session, 'request').mockResolvedValue(result({ contract_version: '1', commands: [prior] }));
  expect((await cache.sync(session)).data).toEqual({ count: 1, sha256: priorHash });
  expect(await cache.read()).toEqual([prior]);
  request.mockResolvedValue(result({ contract_version: '1', commands: [{ ...prior, scope: 'other:read' }] }));
  await expect(cache.sync(session)).rejects.toMatchObject({ code: 'CONTRACT_MISMATCH' });
  expect(await cache.read()).toEqual([prior]);
});

it.runIf(process.platform === 'win32')('syncs only authenticated matching data and isolates offline validation by profile', async () => {
  const directory = await home();
  let requests = 0;
  let body = result(manifest);
  const server = createServer((req, res) => {
    requests++;
    if (req.method !== 'GET' || req.url !== '/api/v1/assistant/commands' || req.headers.authorization !== 'Bearer test-access') {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    const origin = `http://127.0.0.1:${address.port}`;
    const future = new Date(Date.now() + 120000).toISOString();
    await run(directory, 'profile', 'add', 'one', '--url', origin);
    await run(directory, 'profile', 'add', 'two', '--url', origin);
    await new CredentialStore(directory, 'one', origin).save({
      origin, instance_id: 'server', tokens: {
        instance_id: 'server', grant_id: 'test', access_token: 'test-access', refresh_token: 'test-refresh',
        access_expires_at: future, refresh_expires_at: future, grant_expires_at: future,
      },
    });
    const dry = ['project', 'get', '--id', '7', '--dry-run'];
    await expect(run(directory, ...dry)).rejects.toMatchObject({ stdout: expect.stringContaining('SCHEMA_REQUIRED') });
    expect(requests).toBe(0);
    const synced = await run(directory, 'schema', 'sync');
    expect(JSON.parse(synced.stdout).data.count).toBe(manifest.commands.length);
    expect(requests).toBe(1);
    body = result({ ...manifest, commands: manifest.commands.slice(1) });
    await expect(run(directory, 'schema', 'sync')).rejects.toMatchObject({ stdout: expect.stringContaining('CONTRACT_MISMATCH') });
    expect(JSON.parse((await run(directory, ...dry)).stdout).data.params.id).toBe(7);
    await expect(run(directory, ...dry, '--profile', 'two')).rejects.toMatchObject({ stdout: expect.stringContaining('SCHEMA_REQUIRED') });
    const cache = join(directory, 'cache');
    const [file] = await readdir(cache);
    await writeFile(join(cache, file), JSON.stringify([]));
    await expect(run(directory, ...dry)).rejects.toMatchObject({ stdout: expect.stringContaining('CONTRACT_MISMATCH') });
    expect(requests).toBe(2);
  } finally { server.close(); }
});

it('keeps all 19 bundled skills byte-for-byte identical between skills/ and build/mc-work/skills/ with single-channel docs', async () => {
  const sourceSkillsRoot = join(import.meta.dirname, '../skills');
  const marketSkillsRoot = join(root, 'skills');
  const sourceNames = (await readdir(sourceSkillsRoot)).sort();
  const marketNames = (await readdir(marketSkillsRoot)).sort();
  const expectedNames = [...BUNDLED_SKILLS].sort();
  expect(sourceNames).toEqual(expectedNames);
  expect(marketNames).toEqual(expectedNames);
  for (const name of expectedNames) {
    const sourceContent = await readFile(join(sourceSkillsRoot, name, 'SKILL.md'), 'utf8');
    const marketContent = await readFile(join(marketSkillsRoot, name, 'SKILL.md'), 'utf8');
    expect(sourceContent).not.toContain('\r\n');
    expect(marketContent).toBe(sourceContent);
    expect(marketContent).toMatch(new RegExp(`^---\\nname: ${name}\\ndescription: .+\\n---\\n`));
  }
  const readme = await readFile(join(import.meta.dirname, '../README.md'), 'utf8');
  expect(readme).toContain('沐晨市场（MC Work）安装（推荐单一渠道）');
  expect(readme).toContain('mmos-cli.cmd');
  const marketGuide = await readFile(join(root, 'SKILL.md'), 'utf8');
  expect(marketGuide).toContain('mmos-cli doctor');
  expect(marketGuide).toContain('mmos-cli.cmd');
});

it('runs unauthenticated doctor in market distribution without writing files or short-circuiting on LOGIN_REQUIRED', async () => {
  const directory = await home();
  const server = createServer((req, res) => {
    if (req.url === '/api/v1/iam/cli/session') {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        ...result(null),
        ok: false,
        error: { type: 'authorization', code: 'AUTHENTICATION_REQUIRED', retryable: false, hint: 'Login required' },
      }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address() as { port: number };
    const origin = `http://127.0.0.1:${address.port}`;
    await writeFile(join(directory, 'profiles.json'), JSON.stringify({ active: 'local', profiles: { local: { origin } } }));
    const doctor = await run(directory, 'doctor');
    const parsed = JSON.parse(doctor.stdout);
    expect(parsed).toMatchObject({
      ok: true,
      data: {
        profile: 'local',
        origin,
        distribution: 'market',
        auth: { authenticated: false, status: 'unauthenticated', code: 'LOGIN_REQUIRED' },
        connectivity: { reachable: true, cli_status: 'enabled', cli_enabled: true, http_status: 401 },
        schema_cache: { mode: 'market', ready: false, error_code: 'SCHEMA_REQUIRED' },
        session: null,
      },
    });
  } finally { server.close(); }
});

it.runIf(process.platform === 'win32')('reports structured schema_synced status in market auth wait output when sync succeeds or fails', async () => {
  const directory = await home();
  let syncBody: unknown = result(manifest);
  const future = new Date(Date.now() + 120_000).toISOString();
  const server = createServer((req, res) => {
    if (req.url === '/api/v1/iam/cli/device-requests/req-1/token') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result({
        instance_id: 'server',
        grant_id: 'grant-1',
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        access_expires_at: future,
        refresh_expires_at: future,
        grant_expires_at: future,
      })));
      return;
    }
    if (req.url === '/api/v1/assistant/commands') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(syncBody));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address() as { port: number };
    const origin = `http://127.0.0.1:${address.port}`;
    await run(directory, 'profile', 'add', 'one', '--url', origin);
    const store = new CredentialStore(directory, 'one', origin);
    const pendingState = {
      origin,
      instance_id: 'server',
      pending: {
        id: 'req-1',
        instance_id: 'server',
        device_secret: 'dev-secret',
        interval: 1,
        next_poll_at: 0,
        verification_code: 'CODE',
        verification_uri: '/cli/authorize',
        expires_at: future,
        device_name: 'cli',
        scopes: ['project:read'],
        status: 'PENDING',
        object_scope: 'all',
      },
    };
    await store.save(pendingState);
    const okWait = await run(directory, 'auth', 'wait', '--request-id=req-1');
    expect(JSON.parse(okWait.stdout).data).toMatchObject({ authenticated: true, schema_synced: true });

    // Subcommand --help also works offline once market cache is synced.
    const subHelp = await run(directory, 'output', 'jobs', 'get', '--help');
    expect(subHelp.stdout).toContain('Alias: --id -> --job-id');

    // When catalog sync mismatches, wait still succeeds with schema_synced: false and error code.
    syncBody = result({ ...manifest, commands: [] });
    await store.save(pendingState);
    const failSyncWait = await run(directory, 'auth', 'wait', '--request-id=req-1');
    expect(JSON.parse(failSyncWait.stdout).data).toMatchObject({
      authenticated: true,
      schema_synced: false,
      schema_sync_error: 'CONTRACT_MISMATCH',
    });
  } finally { server.close(); }
});

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CredentialStore, withLock, type Credentials } from '../src/auth/credentials.js';
import { Session } from '../src/auth/session.js';
import { catalogProfile, manifest, parseCommand, validateParams } from '../src/commands.js';
import { runDoctor } from '../src/runtime/doctor.js';
import { classifyTransportError, HttpClient, resolveHttpTimeoutMs } from '../src/runtime/http.js';
import { CliError, displayWidth, render, result } from '../src/runtime/output.js';
import { ProfileStore } from '../src/runtime/profile.js';

const execute = promisify(execFile);
const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const dirs: string[] = [];
const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) server.close();
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix = 'mmos-polish-') {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function runCli(directory: string, argv: string[], extraEnv?: Record<string, string>) {
  try {
    return {
      ...(await execute(process.execPath, [entry, ...argv], { env: { ...process.env, MMOS_CLI_HOME: directory, ...extraEnv } })),
      code: 0,
    };
  } catch (error) {
    return error as { stdout: string; stderr: string; code: number };
  }
}

async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

function memoryStore(directory: string, profile: string, origin: string, initial: Credentials | null, loadError?: CliError) {
  let state = initial ? JSON.stringify(initial) : null;
  return new CredentialStore(directory, profile, origin, {
    backend: {
      id: 'memory',
      name: 'Memory Test Store',
      location: join(directory, 'memory.credentials.json'),
      async load() {
        if (loadError) throw loadError;
        return state;
      },
      async save(value) { state = value; },
      async clear() { state = null; },
    },
  });
}

describe('P1: --flag=value, short -h/-v, subcommand --help, and rich validation hints', () => {
  it('supports --flag=value across value flags, empty strings, schema booleans, and global flags', () => {
    const aliasEq = parseCommand(['output', 'jobs', 'get', '--id=854', '--limit=10', '--format=table']);
    expect(aliasEq.id).toBe('output.jobs.get');
    expect(aliasEq.params).toEqual({ job_id: 854, limit: 10 });
    expect(aliasEq.format).toBe('table');

    const emptySearch = parseCommand(['project', 'list', '--search=']);
    expect(emptySearch.params).toEqual({ search: '' });

    const planEq = parseCommand(['operation', 'plan', '--command-id=requirement.unpublish', '--id=1', '--version=2', '--dry-run']);
    expect(planEq.id).toBe('requirement.unpublish');
    expect(planEq.params).toEqual({ id: 1, version: 2 });

    const boolSpec = {
      command_id: 'test.eqbool',
      scope: 'test:read',
      cli_path: ['test', 'eqbool'],
      operation_revision: '1',
      pagination_mode: 'none',
      input_schema: { properties: { active: { type: 'boolean' } } },
    };
    manifest.commands.push(boolSpec);
    try {
      expect(parseCommand(['test', 'eqbool', '--active=true']).params).toEqual({ active: true });
      expect(parseCommand(['test', 'eqbool', '--active=false']).params).toEqual({ active: false });
      expect(() => parseCommand(['test', 'eqbool', '--active=yes'])).toThrowError(expect.objectContaining({ code: 'INVALID_FLAG', exitCode: 2 }));
    } finally {
      manifest.commands.pop();
    }

    expect(() => parseCommand(['project', 'get', '--id=1', '--dry-run=true'])).toThrowError(expect.objectContaining({ code: 'INVALID_FLAG', exitCode: 2 }));
    expect(() => parseCommand(['output', 'jobs', 'get', '--id', '1', '--id=2'])).toThrowError(expect.objectContaining({ code: 'DUPLICATE_FLAG', exitCode: 2 }));

    expect(parseCommand(['-h']).flags.help).toBe(true);
    expect(parseCommand(['-v']).flags.version).toBe(true);
    expect(parseCommand(['output', 'jobs', 'get', '-h'])).toMatchObject({ path: ['output', 'jobs', 'get'], flags: { help: true } });
    // catalogProfile stays null in standalone mode, and --profile=work is parsed cleanly by findOptionValue
    expect(catalogProfile(['project', 'get', '--profile=work', '--id=7'])).toBeNull();
  });

  it('prints focused subcommand help for registered commands and built-ins while preserving global -h and -v', async () => {
    const dir = await makeTempDir();
    const subHelp = await runCli(dir, ['output', 'jobs', 'get', '--help']);
    expect(subHelp.code).toBe(0);
    expect(subHelp.stdout).toContain('mmos-cli output jobs get (output.jobs.get)');
    expect(subHelp.stdout).toContain('Alias: --id -> --job-id');
    expect(subHelp.stdout).toContain('--job-id');
    expect(subHelp.stdout).toContain('integer (> 0)');
    expect(subHelp.stdout).not.toContain('停用命令');

    const shortSubHelp = await runCli(dir, ['call', 'project.get', '-h']);
    expect(shortSubHelp.code).toBe(0);
    expect(shortSubHelp.stdout).toContain('mmos-cli project get (project.get)');

    const builtinHelp = await runCli(dir, ['profile', 'remove', '--help']);
    expect(builtinHelp.code).toBe(0);
    expect(builtinHelp.stdout).toContain('profile remove NAME');

    const topHelp = await runCli(dir, ['-h']);
    expect(topHelp.code).toBe(0);
    expect(topHelp.stdout).toContain('停用命令');

    const topVer = await runCli(dir, ['-v']);
    const fullVer = await runCli(dir, ['--version']);
    expect(topVer.code).toBe(0);
    expect(topVer.stdout.trim()).toBe(fullVer.stdout.trim());
  });

  it('provides actionable MISSING_PARAMETER, INVALID_PARAMETER, UNKNOWN_COMMAND, and --data file errors', async () => {
    expect(() => validateParams('project.billing-application.get', {})).toThrowError(
      expect.objectContaining({
        code: 'MISSING_PARAMETER',
        message: expect.stringMatching(/--project-id.*--application-id/),
      }),
    );
    expect(() => validateParams('trial.list', { status: 'NOPE' })).toThrowError(
      expect.objectContaining({
        code: 'INVALID_PARAMETER',
        message: expect.stringMatching(/--status.*enum:.*SUCCEEDED/),
      }),
    );
    expect(() => validateParams('project.get', { id: 0 })).toThrowError(
      expect.objectContaining({
        code: 'INVALID_PARAMETER',
        message: expect.stringMatching(/--id.*integer \(> 0\)/),
      }),
    );
    expect(() => parseCommand(['output', 'job', 'get'])).toThrowError(
      expect.objectContaining({
        code: 'UNKNOWN_COMMAND',
        message: expect.stringContaining('"output jobs get"'),
      }),
    );
    expect(() => parseCommand(['call', 'project.gett'])).toThrowError(
      expect.objectContaining({
        code: 'UNKNOWN_COMMAND',
        message: expect.stringContaining('"project.get"'),
      }),
    );

    const dir = await makeTempDir();
    const missingData = await runCli(dir, ['project', 'get', '--data', `@${join(dir, 'does-not-exist.json')}`]);
    expect(missingData.code).toBe(2);
    expect(JSON.parse(missingData.stdout).error).toMatchObject({
      code: 'DATA_FILE_UNREADABLE',
      hint: expect.stringContaining('ENOENT'),
    });

    const badJsonPath = join(dir, 'broken.json');
    await writeFile(badJsonPath, '{"id": }', 'utf8');
    const badJson = await runCli(dir, ['project', 'get', '--data', `@${badJsonPath}`]);
    expect(badJson.code).toBe(2);
    expect(JSON.parse(badJson.stdout).error).toMatchObject({
      code: 'INVALID_JSON_INPUT',
      hint: expect.stringContaining('Invalid JSON'),
    });
  });
});

describe('P1: transport error classification, timeout env, auth wait terminal 4xx, and doctor secure store status', () => {
  it('resolves MMOS_CLI_TIMEOUT_MS safely and classifies DNS, refused, timeout, TLS, and proxy notes', () => {
    const origTimeout = process.env.MMOS_CLI_TIMEOUT_MS;
    const origProxy = process.env.HTTPS_PROXY;
    try {
      delete process.env.MMOS_CLI_TIMEOUT_MS;
      expect(resolveHttpTimeoutMs()).toBe(15_000);
      process.env.MMOS_CLI_TIMEOUT_MS = '30000';
      expect(resolveHttpTimeoutMs()).toBe(30_000);
      process.env.MMOS_CLI_TIMEOUT_MS = '50';
      expect(resolveHttpTimeoutMs()).toBe(15_000);
      expect(resolveHttpTimeoutMs(2500)).toBe(2500);

      process.env.HTTPS_PROXY = 'http://alice:super-secret-pass@proxy.corp.local:8080';
      const timeoutErr = classifyTransportError(new DOMException('timed out', 'TimeoutError'), 30_000);
      expect(timeoutErr).toMatchObject({ code: 'TRANSPORT_ERROR', exitCode: 6 });
      expect(timeoutErr.message).toContain('30000ms');
      expect(timeoutErr.message).toContain('HTTP(S)_PROXY');
      expect(timeoutErr.message).not.toContain('super-secret-pass');
      expect(timeoutErr.message).not.toContain('proxy.corp.local');

      const dnsErr = classifyTransportError(Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }), 15_000);
      expect(dnsErr.message).toContain('DNS');
      expect(dnsErr.message).toContain('ENOTFOUND');

      const refusedErr = classifyTransportError(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), 15_000);
      expect(refusedErr.message).toContain('ECONNREFUSED');

      const tlsErr = classifyTransportError(Object.assign(new Error('fetch failed'), { cause: { code: 'CERT_HAS_EXPIRED' } }), 15_000);
      expect(tlsErr.message).toContain('TLS/HTTPS');
      expect(tlsErr.message).toContain('CERT_HAS_EXPIRED');
    } finally {
      if (origTimeout === undefined) delete process.env.MMOS_CLI_TIMEOUT_MS;
      else process.env.MMOS_CLI_TIMEOUT_MS = origTimeout;
      if (origProxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = origProxy;
    }
  });

  it('surfaces trusted 4xx terminal denial in auth wait without mislabeling it as REPAIR_REQUIRED', async () => {
    const origin = await startServer((_req, res) => {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ...result(null),
        ok: false,
        error: { type: 'authorization', code: 'AUTHORIZATION_DENIED', retryable: false, hint: 'User rejected pairing in browser' },
      }));
    });
    const dir = await makeTempDir();
    const future = new Date(Date.now() + 120_000).toISOString();
    const store = memoryStore(dir, 'work', origin, {
      origin,
      instance_id: 'inst-1',
      pending: {
        id: 'req-deny',
        instance_id: 'inst-1',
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
    });
    const session = new Session(new HttpClient(origin), store);
    await expect(session.wait('req-deny')).rejects.toMatchObject({
      code: 'AUTHORIZATION_DENIED',
      exitCode: 4,
      message: 'User rejected pairing in browser',
    });
    const updated = await store.load();
    expect(updated?.repair_required).toBe(false);
    expect(updated?.pending).toBeUndefined();
  });

  it('decouples doctor secure_store_status from repair_required when OS keyring is locked and never leaks proxy secrets', async () => {
    const origin = await startServer((_req, res) => {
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

    const origProxy = process.env.HTTPS_PROXY;
    process.env.HTTPS_PROXY = 'http://bob:topsecret@proxy.internal:3128';
    try {
      const locked = await runDoctor({
        profiles,
        cliVersion: '0.2.5',
        createStore: (d, name, o) => memoryStore(d, name, o, null, new CliError('SECURE_STORE_UNAVAILABLE', 6, 'Keychain is locked')),
      });
      expect(locked.data).toMatchObject({
        secure_store: 'Memory Test Store',
        secure_store_status: 'unavailable',
        secure_store_hint: 'Keychain is locked',
        proxy_env: { https_proxy: true },
        auth: { authenticated: false, status: 'unknown', code: 'SECURE_STORE_UNAVAILABLE' },
        connectivity: { reachable: true, cli_status: 'enabled', cli_enabled: true, http_status: 401 },
      });
      expect(JSON.stringify(locked)).not.toContain('topsecret');
      expect(JSON.stringify(locked)).not.toContain('proxy.internal');

      const corrupted = await runDoctor({
        profiles,
        cliVersion: '0.2.5',
        createStore: (d, name, o) => memoryStore(d, name, o, null, new CliError('SECURE_STORE_FAILED', 6, 'Corrupted ciphertext')),
      });
      expect(corrupted.data).toMatchObject({
        secure_store_status: 'error',
        auth: { authenticated: false, status: 'repair_required', code: 'SECURE_STORE_FAILED' },
      });
    } finally {
      if (origProxy === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = origProxy;
    }
  });
});

describe('P2 & P3: stale lock recovery, profile remove, and CJK-aware table rendering', () => {
  it('recovers stale dead-PID lock files while preserving live locks and reporting lock file path', async () => {
    const dir = await makeTempDir();
    const key = 'stale-lock-key';
    const lockFile = join(dir, `${createHash('sha256').update(key).digest('hex')}.lock`);
    await writeFile(lockFile, JSON.stringify({ pid: 99999999 }), 'utf8');
    const past = new Date(Date.now() - 10_000);
    await utimes(lockFile, past, past);

    let ran = false;
    await withLock(dir, key, async () => { ran = true; }, 1000, 100);
    expect(ran).toBe(true);

    let release!: () => void;
    const held = withLock(dir, 'live-key', () => new Promise<void>(resolve => { release = resolve; }));
    while (!release) await new Promise(resolve => setTimeout(resolve, 5));
    await expect(withLock(dir, 'live-key', async () => {}, 1, 0)).rejects.toMatchObject({
      code: 'CREDENTIAL_LOCKED',
      message: expect.stringMatching(/\.lock \(pid \d+\)/),
    });
    release();
    await held;
  });

  it('removes profiles safely, updates active selection, and guards active credentials unless --force', async () => {
    const dir = await makeTempDir();
    const add1 = await runCli(dir, ['profile', 'add', 'one', '--url=https://one.example.com']);
    expect(add1.code).toBe(0);
    const add2 = await runCli(dir, ['profile', 'add', 'two', '--url=https://two.example.com']);
    expect(add2.code).toBe(0);

    const removed = await runCli(dir, ['profile', 'remove', 'one']);
    expect(removed.code).toBe(0);
    expect(JSON.parse(removed.stdout).data).toEqual({
      active: 'two',
      profiles: { two: { origin: 'https://two.example.com' } },
    });

    const missing = await runCli(dir, ['profile', 'remove', 'nonexistent']);
    expect(missing.code).toBe(2);
    expect(JSON.parse(missing.stdout).error.code).toBe('PROFILE_NOT_FOUND');

    // Simulate a credential file present for profile 'two' (unreadable/corrupted triggers guard too).
    const credHash = createHash('sha256').update('two\nhttps://two.example.com').digest('hex');
    await writeFile(join(dir, `${credHash}.credentials.json`), '{"version":1,"ciphertext":"x"}', 'utf8');

    const guarded = await runCli(dir, ['profile', 'remove', 'two']);
    expect(guarded.code).toBe(3);
    expect(JSON.parse(guarded.stdout).error.code).toBe('LOGOUT_REQUIRED');

    const forced = await runCli(dir, ['profile', 'remove', 'two', '--force']);
    expect(forced.code).toBe(0);
    expect(JSON.parse(forced.stdout).data).toEqual({ profiles: {} });
  });

  it('aligns CJK wide characters properly and truncates oversized cells in table rendering', () => {
    expect(displayWidth('项目A')).toBe(5);
    const table = render(result({
      items: [
        { id: 1, name: '中文项目', note: 'x'.repeat(120) },
        { id: 2, name: 'Alpha', note: { nested: true } },
      ],
    }), 'table');
    const lines = table.split('\n');
    expect(lines).toHaveLength(4);
    const col1Positions = lines.map(line => displayWidth(line.split(' | ')[1]));
    expect(new Set(col1Positions).size).toBe(1);
    expect(lines[2]).toContain('...');
    expect(displayWidth(lines[2].split(' | ')[2])).toBeLessThanOrEqual(80);
  });
});

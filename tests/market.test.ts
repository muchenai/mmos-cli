import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { commandSpec, manifest } from '../src/commands.js';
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

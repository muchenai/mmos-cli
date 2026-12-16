import { createHash } from 'node:crypto';
import { mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { CliError } from '../runtime/output.js';
import { KeyringEnvelopeBackend } from './backends/envelope.js';
import { LinuxSecretServiceProvider } from './backends/linux-secret-service.js';
import { MacOsKeychainProvider } from './backends/macos-keychain.js';
import { WindowsDpapiBackend } from './backends/windows-dpapi.js';
const digest = (value) => createHash('sha256').update(value).digest('hex');
export function createCredentialBackend(directory, profile, origin, key, options) {
  if (options?.backend)
    return options.backend;
  const platform = options?.platform ?? process.platform;
  switch (platform) {
    case 'win32':
      return new WindowsDpapiBackend(directory, key, options?.runner);
    case 'darwin':
      return new KeyringEnvelopeBackend(directory, profile, origin, key, new MacOsKeychainProvider(options?.runner));
    case 'linux':
      return new KeyringEnvelopeBackend(directory, profile, origin, key, new LinuxSecretServiceProvider(options?.runner));
    default:
      throw new CliError('SECURE_STORE_UNSUPPORTED', 6, `Unsupported platform "${platform}" for authentication. Supported secure stores: Windows CurrentUser DPAPI, macOS Keychain, Linux Secret Service`);
  }
}
export class CredentialStore {
  directory;
  origin;
  path;
  key;
  backendName;
  backend;
  constructor(directory, profile, origin, options) {
    this.directory = directory;
    this.origin = origin;
    this.key = digest(`${profile}\n${origin}`);
    this.backend = createCredentialBackend(directory, profile, origin, this.key, options);
    this.path = this.backend.location;
    this.backendName = this.backend.name;
  }
  async save(value) {
    if (value.origin !== this.origin || !value.instance_id)
      throw new CliError('INSTANCE_MISMATCH', 3);
    await this.backend.save(JSON.stringify(value));
  }
  async load() {
    const raw = await this.backend.load();
    if (raw === null)
      return null;
    let value;
    try {
      value = JSON.parse(raw);
    }
    catch {
      throw new CliError('SECURE_STORE_FAILED', 6);
    }
    if (!value || typeof value !== 'object' || value.origin !== this.origin || !value.instance_id) {
      throw new CliError('INSTANCE_MISMATCH', 3);
    }
    return value;
  }
  async clear() { await this.backend.clear(); }
  lock(action) { return withLock(this.directory, this.key, action); }
}
function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  }
  catch (error) {
    return error.code !== 'ESRCH';
  }
}
async function readLockHolder(lockPath) {
  try {
    const [info, raw] = await Promise.all([stat(lockPath), readFile(lockPath, 'utf8')]);
    const ageMs = Math.max(0, Date.now() - info.mtimeMs);
    const parsed = JSON.parse(raw);
    const pid = parsed && typeof parsed === 'object' && typeof parsed.pid === 'number' && Number.isSafeInteger(parsed.pid) && parsed.pid > 0
      ? parsed.pid
      : undefined;
    return { pid, ageMs };
  }
  catch {
    return {};
  }
}
export async function withLock(directory, key, action, timeout = 15_000, staleAfterMs = 5_000) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `${digest(key)}.lock`);
  const deadline = Date.now() + timeout;
  let handle;
  while (!handle) {
    try {
      handle = await open(path, 'wx', 0o600);
    }
    catch (error) {
      if (error.code !== 'EEXIST')
        throw error;
      const holder = await readLockHolder(path);
      if (holder.pid !== undefined &&
        holder.pid !== process.pid &&
        holder.ageMs !== undefined &&
        holder.ageMs >= staleAfterMs &&
        !isProcessAlive(holder.pid)) {
        await unlink(path).catch(() => { });
        continue;
      }
      if (Date.now() >= deadline) {
        const pidNote = holder.pid ? ` (pid ${holder.pid})` : '';
        throw new CliError('CREDENTIAL_LOCKED', 6, `Another process holds the credential lock at ${path}${pidNote}. If it stopped unexpectedly, verify the process has exited before removing its lock file`);
      }
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid }));
    return await action();
  }
  finally {
    await handle.close();
    await unlink(path).catch(() => { });
  }
}
export { KeyringEnvelopeBackend, decodeKeyMaterial, encodeKeyMaterial } from './backends/envelope.js';
export { WindowsDpapiBackend } from './backends/windows-dpapi.js';
export { MacOsKeychainProvider } from './backends/macos-keychain.js';
export { LinuxSecretServiceProvider } from './backends/linux-secret-service.js';

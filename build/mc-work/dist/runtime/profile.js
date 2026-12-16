import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { CliError } from './output.js';
export const MISSING = Symbol('MISSING');
export function normalizeOrigin(value) {
  let url;
  try {
    url = new URL(value);
  }
  catch {
    throw new CliError('INVALID_ORIGIN');
  }
  const authority = value.match(/^https?:\/\/([^/\\\s?#]+)\/?$/i)?.[1];
  const loopback = authority?.match(/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i);
  if (!authority || url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)))
    throw new CliError('INVALID_ORIGIN');
  return url.origin;
}
export const configDir = () => process.env.MMOS_CLI_HOME ?? join(homedir(), '.mmos-cli');
export async function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  try {
    await rename(temporary, path);
  }
  catch (error) {
    await unlink(temporary).catch(() => { });
    throw error;
  }
}
export async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  }
  catch (error) {
    if (error.code === 'ENOENT')
      return fallback;
    throw new CliError('LOCAL_STATE_INVALID', 6);
  }
}
export class ProfileStore {
  directory;
  productionOrigin;
  constructor(directory = configDir(), productionOrigin) {
    this.directory = directory;
    this.productionOrigin = productionOrigin;
  }
  async load(includeProduction = true) {
    const raw = await readJson(join(this.directory, 'profiles.json'), { profiles: {} });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      !('profiles' in raw) || !raw.profiles || typeof raw.profiles !== 'object' || Array.isArray(raw.profiles) ||
      ('active' in raw && typeof raw.active !== 'string')) {
      throw new CliError('LOCAL_STATE_INVALID', 6);
    }
    const state = raw;
    if (includeProduction && this.productionOrigin && !Object.hasOwn(state.profiles, 'prod') && state.active !== 'prod') {
      if (state.active === undefined && !Object.keys(state.profiles).length)
        state.active = 'prod';
      state.profiles.prod = { origin: this.productionOrigin };
    }
    return state;
  }
  async save(state) {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await atomicJson(join(this.directory, 'profiles.json'), state);
  }
  async add(name, origin) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name))
      throw new CliError('INVALID_PROFILE_NAME');
    origin = normalizeOrigin(origin);
    const state = await this.load(name === 'prod');
    if (Object.hasOwn(state.profiles, name) && state.profiles[name].origin !== origin)
      throw new CliError('PROFILE_TARGET_CHANGED', 2, 'Create a new profile and pair this target');
    state.profiles[name] = { origin };
    state.active ??= name;
    await this.save(state);
  }
  async use(name) {
    const state = await this.load(name === 'prod');
    if (!Object.hasOwn(state.profiles, name))
      throw new CliError('PROFILE_NOT_FOUND');
    state.active = name;
    await this.save(state);
  }
  async remove(name) {
    const state = await this.load(false);
    if (!Object.hasOwn(state.profiles, name)) {
      throw new CliError('PROFILE_NOT_FOUND', 2, `Profile "${name}" does not exist in local configuration`);
    }
    const removed = { name, origin: state.profiles[name].origin };
    delete state.profiles[name];
    if (state.active === name) {
      const remaining = Object.keys(state.profiles);
      if (remaining.length > 0)
        state.active = remaining[0];
      else
        delete state.active;
    }
    await this.save(state);
    return removed;
  }
  async select(name) {
    const state = await this.load();
    name ??= state.active;
    if (!name || !Object.hasOwn(state.profiles, name))
      throw new CliError('PROFILE_REQUIRED', 2, 'Run profile add NAME --url URL');
    return { name, origin: normalizeOrigin(state.profiles[name].origin) };
  }
}

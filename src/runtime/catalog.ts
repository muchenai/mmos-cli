import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Session } from '../auth/session.js';
import type { CommandSpec } from '../commands.js';
import { CliError, result } from './output.js';
import { atomicJson, readJson } from './profile.js';

export interface CatalogIndex {
  ids: string[];
  sha256: string;
  compatibleSha256?: string[];
  disabledHelp: string;
}

// Exported JSON is key-sorted, whereas Django's live JSON preserves insertion order.
export function catalogHash(commands: unknown[]): string {
  const canonical = JSON.stringify(commands, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value);
  return createHash('sha256').update(canonical).digest('hex');
}

function mismatch() {
  return new CliError('CONTRACT_MISMATCH', 5, '命令清单与当前 CLI 不匹配，请确认服务地址和版本后运行 mmos-cli schema sync');
}

// Only accept the exact definitions reviewed at build time. New server commands
// cannot change the client's flags, confirmation requirements or login scopes.
function verify(commands: unknown, index: CatalogIndex) {
  if (!Array.isArray(commands) || commands.length !== index.ids.length) throw mismatch();
  const sha256 = catalogHash(commands);
  if (sha256 !== index.sha256 && !index.compatibleSha256?.includes(sha256)) throw mismatch();
  return { commands: commands as CommandSpec[], sha256 };
}

export class MarketCatalog {
  private readonly path: string;

  constructor(private readonly index: CatalogIndex, directory: string, profile: string, origin: string) {
    const key = createHash('sha256').update(JSON.stringify([profile, origin, index.sha256])).digest('hex');
    this.path = join(directory, 'cache', `${key}.json`);
  }

  async read() {
    const commands = await readJson<unknown>(this.path, undefined);
    if (commands === undefined) throw new CliError('SCHEMA_REQUIRED', 3, '请先登录，已登录可运行 mmos-cli schema sync');
    return verify(commands, this.index).commands;
  }

  async sync(session: Session) {
    const { data } = await session.request<{ contract_version: string; commands: unknown[] }>('/api/v1/assistant/commands');
    if (data?.contract_version !== '1' || !Array.isArray(data.commands)) throw mismatch();
    const byId = new Map<string, unknown>();
    for (const spec of data.commands) {
      if (!spec || typeof spec !== 'object' || !('command_id' in spec) ||
          typeof spec.command_id !== 'string' || byId.has(spec.command_id)) throw mismatch();
      byId.set(spec.command_id, spec);
    }
    const { commands, sha256 } = verify(this.index.ids.map(id => byId.get(id)), this.index);
    await mkdir(dirname(this.path), { recursive: true, mode: 0o700 });
    await atomicJson(this.path, commands);
    return result({ count: commands.length, sha256 });
  }
}

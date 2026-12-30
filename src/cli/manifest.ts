import { readFileSync } from 'node:fs';
import { CliError } from '../runtime/output.js';
import type { CatalogIndex } from '../runtime/catalog.js';

export const BUNDLED_SKILLS = [
  'mmos-shared',
  'mmos-project',
  'mmos-quotation',
  'mmos-acceptance',
  'mmos-settlement',
  'mmos-approval',
  'mmos-output',
  'mmos-attendance',
  'mmos-operating',
  'mmos-scheduling',
  'mmos-finance',
  'mmos-customer',
  'mmos-organization',
  'mmos-payroll',
  'mmos-hr',
  'mmos-hr-onboarding',
  'mmos-hr-contracts',
  'mmos-integration',
  'mmos-iam-audit',
] as const;

export interface Field {
  $ref?: string;
  const?: unknown;
  type?: string;
  anyOf?: Field[];
  oneOf?: Field[];
  allOf?: Field[];
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  maxLength?: number;
  minLength?: number;
  pattern?: string;
  format?: string;
  items?: Field;
  properties?: Record<string, Field>;
  patternProperties?: Record<string, Field>;
  propertyNames?: Field;
  minProperties?: number;
  maxProperties?: number;
  required?: string[];
  additionalProperties?: boolean | Field;
  minItems?: number;
  maxItems?: number;
}

export interface DomainMeta {
  domain: string;
  label: string;
  order: number;
  command_count: number;
  available_count: number;
  not_enabled_count: number;
}

export interface ScopeMeta {
  scope: string;
  domain: string;
  domain_label: string;
  group: string;
  group_label: string;
  label: string;
  risk: string;
  confirmation_mode: string;
  availability: string;
  commands: string[];
}

export interface ScopePreset {
  name: string;
  label: string;
  group: string;
  risk: string;
  scopes: string[];
}

export interface CommandSpec {
  command_id: string;
  domain?: string;
  group?: string;
  title_zh?: string;
  scope: string;
  cli_path: string[];
  operation_revision: string;
  pagination_mode: string;
  risk?: string;
  availability?: string;
  confirmation_mode?: string;
  reason?: string | null;
  reason_code?: string | null;
  replacement_commands?: string[];
  transport?: string;
  async_mode?: string;
  binary_spec?: { file_field?: string; max_bytes?: number; file_optional?: boolean } | null;
  idempotency_mode?: string;
  idempotency_key_schema?: Field | null;
  domain_idempotency_key?: { parameter: string; mapping: string; must_match: boolean } | null;
  input_schema: { properties: Record<string, Field>; required?: string[]; $defs?: Record<string, Field> };
}

export interface Manifest {
  contract_version: string;
  domains?: DomainMeta[];
  scopes?: ScopeMeta[];
  scope_presets?: ScopePreset[];
  commands: CommandSpec[];
}

const manifestUrl = new URL('../manifest.json', import.meta.url);
// Only the MC Work distribution loads command schemas from a verified per-profile cache.
export const { catalog, ...manifest }: Manifest & { catalog?: CatalogIndex } = JSON.parse(readFileSync(manifestUrl, 'utf8'));

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

export function suggestStrings(input: string, candidates: readonly string[], limit = 3): string[] {
  const normalized = input.trim().toLowerCase();
  if (!normalized || !candidates.length) return [];
  const compact = normalized.replace(/[-_. ]+/g, '');
  const ranked = [...new Set(candidates)]
    .map(cand => {
      const lower = cand.toLowerCase();
      const candCompact = lower.replace(/[-_. ]+/g, '');
      const dist = Math.min(levenshtein(normalized, lower), levenshtein(compact, candCompact));
      const maxDist = Math.max(1, Math.min(4, Math.floor(Math.max(normalized.length, lower.length) / 3)));
      const prefixBonus = lower.startsWith(normalized) || normalized.startsWith(lower) ? -1 : 0;
      return { cand, dist, maxDist, score: dist + prefixBonus };
    })
    .filter(item => item.dist <= item.maxDist && item.dist < Math.max(normalized.length, item.cand.length))
    .sort((a, b) => a.score - b.score || a.dist - b.dist || a.cand.localeCompare(b.cand));
  return ranked.slice(0, limit).map(item => item.cand);
}

export function commandSpec(id: string): CommandSpec {
  const spec = manifest.commands.find(command => command.command_id === id);
  if (!spec) {
    const suggestions = suggestStrings(id, manifest.commands.map(command => command.command_id), 3);
    const didYouMean = suggestions.length
      ? ` Did you mean ${suggestions.map(item => `"${item}"`).join(' or ')}?`
      : '';
    throw new CliError('UNKNOWN_COMMAND', 2, `Unknown command "${id}".${didYouMean} Use "mmos-cli schema --list" to list available operation IDs`);
  }
  return spec;
}

export function hasReplacements(spec: CommandSpec): spec is CommandSpec & { replacement_commands: string[] } {
  return spec.availability === 'not_enabled' && Boolean(spec.replacement_commands?.length);
}

export function disabledHint(spec: CommandSpec): string {
  const reason = `${spec.reason_code}: ${spec.reason}`;
  return hasReplacements(spec)
    ? `${reason} 正式入口：${spec.replacement_commands.join('、')}。查看新参数：mmos-cli schema ${spec.command_id} --replacements`
    : reason;
}

export const disabledHelp = catalog?.disabledHelp ?? manifest.commands
  .filter(spec => spec.availability === 'not_enabled')
  .map(spec => `${spec.command_id} — ${disabledHint(spec)}`).join('\n');

export function replacementGuide(specs: CommandSpec[]) {
  const items = [];
  for (const spec of specs) {
    if (!hasReplacements(spec)) continue;
    const replacements = spec.replacement_commands.map(id => {
      const target = commandSpec(id);
      return {
        command_id: id,
        cli_path: target.cli_path.join(' '),
        title_zh: target.title_zh,
        risk: target.risk,
        scope: target.scope,
        confirmation_mode: target.confirmation_mode,
        idempotency_mode: target.idempotency_mode,
        required: target.input_schema.required ?? [],
        schema_command: `mmos-cli schema ${id}`,
      };
    });
    items.push({ command_id: spec.command_id, reason_code: spec.reason_code, reason: spec.reason, replacements });
  }
  return { count: items.length, items };
}

export function isDownloadSpec(spec: CommandSpec): boolean {
  return spec.transport === 'download' || spec.transport === 'export' || spec.command_id === 'file.download';
}

export function virtualMultipartFileField(spec: CommandSpec): { field: string; required: boolean } | undefined {
  if (spec.transport !== 'multipart') return undefined;
  const field = spec.binary_spec?.file_field;
  if (!field || Object.hasOwn(spec.input_schema.properties, field)) return undefined;
  return { field, required: spec.binary_spec?.file_optional !== true };
}

export function expandRequestedScopes(requested?: string[]): string[] {
  if (requested === undefined) {
    // Consent can narrow these scopes. The server checks the employee's current permissions on every call.
    const enabled = (manifest.scopes ?? []).filter(item => item.availability === 'available');
    if (!enabled.length) throw new CliError('INVALID_SCOPE', 2, '当前契约没有可用的 CLI 权限');
    return enabled.map(item => item.scope);
  }
  const presets = new Map((manifest.scope_presets ?? []).map(preset => [preset.name, preset.scopes]));
  const known = new Set(catalog ? manifest.scopes?.map(item => item.scope) : manifest.commands.map(command => command.scope));
  const expanded: string[] = [];
  for (const raw of requested) {
    const token = raw.trim();
    if (!token) throw new CliError('INVALID_SCOPE');
    const presetScopes = presets.get(token);
    if (presetScopes) {
      for (const scope of presetScopes) expanded.push(scope);
    } else if (known.has(token)) {
      expanded.push(token);
    } else {
      throw new CliError('INVALID_SCOPE', 2, `Unknown scope or preset: ${token}`);
    }
  }
  if (!expanded.length) throw new CliError('INVALID_SCOPE');
  return [...new Set(expanded)];
}

export function filterManifest(options: { domain?: string; search?: string; list?: boolean; replacements?: boolean }) {
  const domain = options.domain?.trim().toLowerCase();
  const search = options.search?.trim().toLowerCase();
  const filtered = manifest.commands.filter(spec => {
    if (domain && spec.domain?.toLowerCase() !== domain && spec.group?.toLowerCase() !== domain) return false;
    if (search) {
      const haystack = `${spec.command_id} ${spec.cli_path.join(' ')} ${spec.scope} ${spec.title_zh ?? ''}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
  if (options.replacements) return replacementGuide(filtered);
  if (options.list) {
    return {
      contract_version: manifest.contract_version,
      count: filtered.length,
      items: filtered.map(spec => ({
        command_id: spec.command_id,
        cli_path: spec.cli_path.join(' '),
        domain: spec.domain ?? 'annotation',
        group: spec.group ?? '',
        title_zh: spec.title_zh ?? '',
        scope: spec.scope,
        risk: spec.risk ?? 'read',
        confirmation_mode: spec.confirmation_mode ?? 'none',
        transport: spec.transport ?? 'json',
        availability: spec.availability ?? 'available',
      })),
    };
  }
  return {
    ...manifest,
    commands: filtered,
  };
}

export function listScopes(domain?: string) {
  const filter = domain?.trim().toLowerCase();
  const scopes = (manifest.scopes ?? []).filter(item =>
    !filter || item.domain.toLowerCase() === filter || item.group.toLowerCase() === filter,
  );
  const presets = (manifest.scope_presets ?? []).filter(preset =>
    !filter || preset.group === 'all' || preset.group.toLowerCase() === filter,
  );
  return { domains: manifest.domains ?? [], presets, scopes };
}

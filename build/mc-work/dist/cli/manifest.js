import { readFileSync } from 'node:fs';
import { CliError } from '../runtime/output.js';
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
];
const manifestUrl = new URL('../manifest.json', import.meta.url);
export const { catalog, ...manifest } = JSON.parse(readFileSync(manifestUrl, 'utf8'));
export function levenshtein(a, b) {
  if (a === b)
    return 0;
  if (!a.length)
    return b.length;
  if (!b.length)
    return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array(b.length + 1);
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
export function suggestStrings(input, candidates, limit = 3) {
  const normalized = input.trim().toLowerCase();
  if (!normalized || !candidates.length)
    return [];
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
export function commandSpec(id) {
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
export function hasReplacements(spec) {
  return spec.availability === 'not_enabled' && Boolean(spec.replacement_commands?.length);
}
export function disabledHint(spec) {
  const reason = `${spec.reason_code}: ${spec.reason}`;
  return hasReplacements(spec)
    ? `${reason} 正式入口：${spec.replacement_commands.join('、')}。查看新参数：mmos-cli schema ${spec.command_id} --replacements`
    : reason;
}
export const disabledHelp = catalog?.disabledHelp ?? manifest.commands
  .filter(spec => spec.availability === 'not_enabled')
  .map(spec => `${spec.command_id} — ${disabledHint(spec)}`).join('\n');
export function replacementGuide(specs) {
  const items = [];
  for (const spec of specs) {
    if (!hasReplacements(spec))
      continue;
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
export function isDownloadSpec(spec) {
  return spec.transport === 'download' || spec.transport === 'export' || spec.command_id === 'file.download';
}
export function virtualMultipartFileField(spec) {
  if (spec.transport !== 'multipart')
    return undefined;
  const field = spec.binary_spec?.file_field;
  if (!field || Object.hasOwn(spec.input_schema.properties, field))
    return undefined;
  return { field, required: spec.binary_spec?.file_optional !== true };
}
export function expandRequestedScopes(requested) {
  if (requested === undefined) {
    const enabled = (manifest.scopes ?? []).filter(item => item.availability === 'available');
    if (!enabled.length)
      throw new CliError('INVALID_SCOPE', 2, '当前契约没有可用的 CLI 权限');
    return enabled.map(item => item.scope);
  }
  const presets = new Map((manifest.scope_presets ?? []).map(preset => [preset.name, preset.scopes]));
  const known = new Set(catalog ? manifest.scopes?.map(item => item.scope) : manifest.commands.map(command => command.scope));
  const expanded = [];
  for (const raw of requested) {
    const token = raw.trim();
    if (!token)
      throw new CliError('INVALID_SCOPE');
    const presetScopes = presets.get(token);
    if (presetScopes) {
      for (const scope of presetScopes)
        expanded.push(scope);
    }
    else if (known.has(token)) {
      expanded.push(token);
    }
    else {
      throw new CliError('INVALID_SCOPE', 2, `Unknown scope or preset: ${token}`);
    }
  }
  if (!expanded.length)
    throw new CliError('INVALID_SCOPE');
  return [...new Set(expanded)];
}
export function filterManifest(options) {
  const domain = options.domain?.trim().toLowerCase();
  const search = options.search?.trim().toLowerCase();
  const filtered = manifest.commands.filter(spec => {
    if (domain && spec.domain?.toLowerCase() !== domain && spec.group?.toLowerCase() !== domain)
      return false;
    if (search) {
      const haystack = `${spec.command_id} ${spec.cli_path.join(' ')} ${spec.scope} ${spec.title_zh ?? ''}`.toLowerCase();
      if (!haystack.includes(search))
        return false;
    }
    return true;
  });
  if (options.replacements)
    return replacementGuide(filtered);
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
export function listScopes(domain) {
  const filter = domain?.trim().toLowerCase();
  const scopes = (manifest.scopes ?? []).filter(item => !filter || item.domain.toLowerCase() === filter || item.group.toLowerCase() === filter);
  const presets = (manifest.scope_presets ?? []).filter(preset => !filter || preset.group === 'all' || preset.group.toLowerCase() === filter);
  return { domains: manifest.domains ?? [], presets, scopes };
}

import { isDeepStrictEqual } from 'node:util';
import { CliError } from '../runtime/output.js';
import {
  catalog,
  commandSpec,
  disabledHint,
  hasReplacements,
  isDownloadSpec,
  levenshtein,
  manifest,
  suggestStrings,
  virtualMultipartFileField,
  type CommandSpec,
} from './manifest.js';
import { containsNullByte, describeFieldExpectation, matchesField, parameterType, validateParams } from './validator.js';

export interface Parsed {
  path: string[]; id?: string; params: Record<string, unknown>;
  flags: Record<string, string | boolean>; format: string;
}

type FlagKind = 'boolean' | 'value' | 'schema-boolean';
const globalFlags = ['profile', 'json', 'format', 'help', 'version'];
const globalValueFlags = new Set(['profile', 'format']);
const globalBooleanFlags = new Set(['json', 'help']);
const operationKeyPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

const BUILTIN_COMMANDS = [
  'profile add', 'profile list', 'profile use', 'profile remove',
  'auth login', 'auth wait', 'auth status', 'auth logout',
  'whoami', 'doctor', 'capabilities', 'scopes list',
  'schema', 'schema sync', 'skills list', 'skills read',
  'call', 'operation plan', 'operation get', 'operation execute', 'operation result',
  'approval review', 'file upload-result',
  'project +brief', 'work +today', 'output +summary', 'attendance +month',
  'operating +dashboard', 'finance +overview', 'customer +brief',
  'hr +person-brief', 'hr +onboarding-today',
] as const;

const BUILTIN_HELP: Record<string, string> = {
  'profile': 'mmos-cli profile add NAME --url URL | profile list | profile use NAME | profile remove NAME [--force]',
  'profile add': 'Usage: mmos-cli profile add NAME --url URL\nAdds an environment profile (HTTPS required; HTTP allowed only for loopback).',
  'profile list': 'Usage: mmos-cli profile list\nLists configured profiles and the active origin.',
  'profile use': 'Usage: mmos-cli profile use NAME\nSwitches the active profile.',
  'profile remove': 'Usage: mmos-cli profile remove NAME [--force]\nRemoves a saved profile. Requires auth logout first unless --force is passed.',
  'auth': 'mmos-cli auth login [--no-wait] [--scopes SCOPE,...] | auth wait [--request-id ID] | auth status | auth logout',
  'auth login': 'Usage: mmos-cli auth login [--no-wait] [--scopes SCOPE_OR_PRESET,...]\nStarts device-flow web authorization. Use --scopes all:read for ordinary read-only access.',
  'auth wait': 'Usage: mmos-cli auth wait [--request-id ID]\nPolls until the pending web authorization is confirmed.',
  'auth status': 'Usage: mmos-cli auth status\nDisplays current delegated grant and scopes.',
  'auth logout': 'Usage: mmos-cli auth logout\nRevokes the active delegated grant remotely and clears local credentials.',
  'whoami': 'Usage: mmos-cli whoami\nDisplays the authenticated session and active delegated scopes.',
  'doctor': 'Usage: mmos-cli doctor [--profile NAME]\nRuns full local & server diagnostics (works even before logging in).',
  'capabilities': 'Usage: mmos-cli capabilities [--domain DOMAIN]\nQueries the live server command catalog.',
  'scopes list': 'Usage: mmos-cli scopes list [--domain DOMAIN]\nLists available scopes and presets offline.',
  'schema': 'Usage: mmos-cli schema [COMMAND_ID] [--domain DOMAIN] [--search TEXT] [--list] [--replacements]\nInspects command schemas and migration guides.',
  'schema sync': 'Usage: mmos-cli schema sync\nSyncs and verifies the server command catalog into the local per-profile cache.',
  'skills': 'mmos-cli skills list | skills read NAME',
  'skills list': 'Usage: mmos-cli skills list\nLists all 19 bundled MMOS domain guides.',
  'skills read': 'Usage: mmos-cli skills read NAME\nReads a bundled skill guide (start with mmos-shared).',
  'operation': 'mmos-cli operation plan|get|execute|result',
  'operation plan': 'Usage: mmos-cli operation plan --command-id ID --data @payload.json [--dry-run]\nCreates a plan without executing it. PENDING requires web confirmation (exit 10). CONFIRMED is ready for explicit execution (exit 0).',
  'operation get': 'Usage: mmos-cli operation get --id UUID\nReads the confirmation status and confirmation_url of a plan.',
  'operation execute': 'Usage: mmos-cli operation execute --id UUID --idempotency-key KEY\nExecutes a confirmed plan with an explicit idempotency key.',
  'operation result': 'Usage: mmos-cli operation result --command-id ID --idempotency-key KEY\nQueries the execution receipt after EXECUTION_OUTCOME_UNKNOWN.',
  'approval review': 'Usage: mmos-cli approval review --task-id ID --version N --decision approve|return [--reason TEXT] [--period-start YYYY-MM-DD] [--period-end YYYY-MM-DD]',
  'file upload-result': 'Usage: mmos-cli file upload-result --idempotency-key KEY\nQueries the dedicated upload receipt by original idempotency key.',
  'project +brief': 'Usage: mmos-cli project +brief --id ID\nAggregates project, trial, quotation, acceptance, and settlement summary.',
  'work +today': 'Usage: mmos-cli work +today\nAggregates pending approvals and project summary.',
  'output +summary': 'Usage: mmos-cli output +summary --project-id ID [--date-from YYYY-MM-DD] [--date-to YYYY-MM-DD]',
  'attendance +month': 'Usage: mmos-cli attendance +month --month YYYY-MM [--owner-pm-id ID]',
  'operating +dashboard': 'Usage: mmos-cli operating +dashboard [--kind KIND] [--selected-date YYYY-MM-DD] [--custom-end YYYY-MM-DD] [--pm-id ID] [--project-ids IDS] [--group-ids IDS]',
  'finance +overview': 'Usage: mmos-cli finance +overview [--date-from YYYY-MM-DD] [--date-to YYYY-MM-DD]',
  'customer +brief': 'Usage: mmos-cli customer +brief --id ID',
  'hr +person-brief': 'Usage: mmos-cli hr +person-brief --id ID',
  'hr +onboarding-today': 'Usage: mmos-cli hr +onboarding-today [--day YYYY-MM-DD]',
};

interface FlagToken {
  name: string;
  hasInline: boolean;
  inlineValue?: string;
}

function parseFlagToken(token: string, atTopLevel: boolean): FlagToken | null {
  if (token === '-h') return { name: 'help', hasInline: false };
  if (token === '-v' && atTopLevel) return { name: 'version', hasInline: false };
  if (!token.startsWith('--') || token.length <= 2) return null;
  const body = token.slice(2);
  const eq = body.indexOf('=');
  if (eq !== -1) {
    return { name: body.slice(0, eq), hasInline: true, inlineValue: body.slice(eq + 1) };
  }
  return { name: body, hasInline: false };
}

function isNextValueToken(token: string | undefined): token is string {
  return token !== undefined && !token.startsWith('--');
}

function extractLeadingPath(argv: string[]): { path: string[]; hasHelp: boolean; hasTopLevelVersion: boolean } {
  const path: string[] = [];
  let hasHelp = false;
  let hasTopLevelVersion = false;
  let sawNonGlobalFlag = false;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      hasHelp = true;
      continue;
    }
    if (!sawNonGlobalFlag) {
      const parsed = parseFlagToken(token, path.length === 0);
      if (!parsed) {
        path.push(token);
        continue;
      }
      if (parsed.name === 'version' && path.length === 0 && !parsed.hasInline && (!argv[i + 1] || argv[i + 1].startsWith('--'))) {
        hasTopLevelVersion = true;
        continue;
      }
      if (globalBooleanFlags.has(parsed.name)) {
        if (parsed.hasInline) sawNonGlobalFlag = true;
        continue;
      }
      if (globalValueFlags.has(parsed.name)) {
        if (!parsed.hasInline) {
          if (!isNextValueToken(argv[i + 1])) {
            sawNonGlobalFlag = true;
            continue;
          }
          i++;
        }
        continue;
      }
      sawNonGlobalFlag = true;
    } else if (token.startsWith('--') && !token.includes('=') && isNextValueToken(argv[i + 1])) {
      // Skip value of a non-global flag so `-h` used as a flag value isn't confused with --help.
      if (argv[i + 1] === '-h') i++;
    }
  }
  return { path, hasHelp, hasTopLevelVersion };
}

export function catalogProfile(argv: string[]) {
  if (!catalog) return null;
  const { path, hasHelp, hasTopLevelVersion } = extractLeadingPath(argv);
  if (hasHelp || hasTopLevelVersion ||
      ['auth', 'profile', 'skills', 'scopes', 'whoami', 'doctor', 'capabilities'].includes(path[0]) ||
      path.join(' ') === 'schema sync') return null;
  return { name: findOptionValue(argv, 'profile') };
}

export function findOptionValue(argv: string[], optionName: string): string | undefined {
  const exact = `--${optionName}`;
  const prefix = `--${optionName}=`;
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith(prefix)) return token.slice(prefix.length);
    if (token === exact && isNextValueToken(argv[i + 1])) return argv[i + 1];
  }
  return undefined;
}

export function singlePrimaryKeyAlias(spec?: CommandSpec): string | undefined {
  if (!spec || spec.risk === 'write') return undefined;
  const isGet = spec.cli_path[spec.cli_path.length - 1] === 'get' || spec.command_id.endsWith('.get');
  if (!isGet) return undefined;
  const properties = spec.input_schema.properties;
  if (Object.hasOwn(properties, 'id')) return undefined;
  const required = spec.input_schema.required ?? [];
  if (required.length !== 1) return undefined;
  const target = required[0];
  if (!target.endsWith('_id') || !Object.hasOwn(properties, target)) return undefined;
  return target;
}

function formatSuggestionList(suggestions: string[]): string {
  const formatted = suggestions.map(flag => `--${flag}`);
  if (formatted.length === 1) return `Did you mean ${formatted[0]}?`;
  if (formatted.length === 2) return `Did you mean ${formatted[0]} or ${formatted[1]}?`;
  return `Did you mean ${formatted.slice(0, -1).join(', ')} or ${formatted[formatted.length - 1]}?`;
}

function unsupportedFlagHint(flagName: string, flagKinds: Map<string, FlagKind>, spec?: CommandSpec): string {
  const aliasTarget = singlePrimaryKeyAlias(spec);
  const globalSet = new Set(globalFlags);
  let primaryFlags: string[];
  let commandMetaFlags: string[];
  if (spec) {
    const virtualFile = virtualMultipartFileField(spec);
    const virtualFileFlag = virtualFile?.field.replaceAll('_', '-');
    const required = new Set(spec.input_schema.required ?? []);
    const allSchemaFlags = Object.keys(spec.input_schema.properties).map(key => key.replaceAll('_', '-'));
    const requiredFlags = [
      ...[...required].filter(key => Object.hasOwn(spec.input_schema.properties, key)).map(key => key.replaceAll('_', '-')),
      ...(virtualFile?.required && virtualFileFlag ? [virtualFileFlag] : []),
    ];
    const optionalFlags = [
      ...allSchemaFlags.filter(flag => !requiredFlags.includes(flag)),
      ...(virtualFile && !virtualFile.required && virtualFileFlag ? [virtualFileFlag] : []),
    ];
    primaryFlags = [...requiredFlags, ...optionalFlags];
    const primarySet = new Set(primaryFlags);
    commandMetaFlags = [...flagKinds.keys()].filter(flag => !globalSet.has(flag) && !primarySet.has(flag) && !(aliasTarget && flag === 'id'));
  } else {
    primaryFlags = [...flagKinds.keys()].filter(flag => !globalSet.has(flag));
    commandMetaFlags = [];
  }

  const searchPool = [...primaryFlags, ...commandMetaFlags];
  const dashed = flagName.toLowerCase().replaceAll('_', '-');
  const compact = dashed.replaceAll('-', '');
  const suggestions: string[] = [];

  if (searchPool.includes(dashed)) {
    suggestions.push(dashed);
  }
  if (!suggestions.length) {
    const compactMatch = searchPool.find(cand => cand.replaceAll('-', '') === compact);
    if (compactMatch) suggestions.push(compactMatch);
  }
  if (!suggestions.length && primaryFlags.includes(`${dashed}-id`)) {
    suggestions.push(`${dashed}-id`);
  }
  if (!suggestions.length && dashed === 'id') {
    const idFlags = primaryFlags.filter(flag => flag.endsWith('-id'));
    if (idFlags.length > 0) suggestions.push(...idFlags.slice(0, 3));
  }
  if (!suggestions.length && dashed.endsWith('-id')) {
    const idFlags = primaryFlags.filter(flag => flag.endsWith('-id'));
    const rankedId = idFlags
      .map(cand => ({ cand, dist: Math.min(levenshtein(dashed, cand), levenshtein(compact, cand.replaceAll('-', ''))) }))
      .filter(item => item.dist <= 2)
      .sort((a, b) => a.dist - b.dist);
    if (rankedId.length > 0) {
      suggestions.push(...rankedId.slice(0, 3).map(item => item.cand));
    } else if (idFlags.length === 1) {
      suggestions.push(idFlags[0]);
    }
  }
  if (!suggestions.length) {
    const primarySet = new Set(primaryFlags);
    const allCandidates = [...searchPool, ...globalFlags.filter(flag => flagKinds.has(flag))];
    const ranked = allCandidates
      .map(cand => {
        const dist = Math.min(levenshtein(dashed, cand), levenshtein(compact, cand.replaceAll('-', '')));
        const maxDist = Math.max(1, Math.min(3, Math.floor(Math.max(dashed.length, cand.length) / 3)));
        return { cand, dist, maxDist, isPrimary: primarySet.has(cand) };
      })
      .filter(item => item.dist <= item.maxDist && item.dist < Math.max(dashed.length, item.cand.length))
      .sort((a, b) => a.dist - b.dist || (a.isPrimary === b.isPrimary ? 0 : a.isPrimary ? -1 : 1));
    suggestions.push(...ranked.slice(0, 3).map(item => item.cand));
  }

  const parts = [`Unsupported flag --${flagName}.`];
  if (suggestions.length > 0) parts.push(formatSuggestionList(suggestions));
  const listed = primaryFlags.length > 0 ? primaryFlags : commandMetaFlags;
  if (listed.length > 0) {
    const preview = listed.slice(0, 10).map(flag => `--${flag}`).join(', ');
    if (listed.length > 10 && spec) {
      parts.push(`Allowed flags: ${preview}, ... (run "mmos-cli schema ${spec.command_id}" for all flags)`);
    } else if (listed.length > 10) {
      parts.push(`Allowed flags: ${preview}, ...`);
    } else {
      parts.push(`Allowed flags: ${preview}`);
    }
  } else {
    parts.push(`Allowed global flags: ${[...flagKinds.keys()].map(flag => `--${flag}`).join(', ')}`);
  }
  return parts.join(' ');
}

function unknownCommandHint(path: string[]): string {
  const entered = path.join(' ');
  const candidates = [
    ...BUILTIN_COMMANDS,
    ...manifest.commands.map(command => command.cli_path.join(' ')),
  ];
  const suggestions = suggestStrings(entered, candidates, 3);
  const didYouMean = suggestions.length
    ? ` Did you mean ${suggestions.map(item => `"${item}"`).join(' or ')}?`
    : '';
  return `Unknown command "${entered}".${didYouMean} Run "mmos-cli schema --search <keyword> --list" or "mmos-cli --help".`;
}

export function resolveHelpSpec(path: string[], argv: string[]): CommandSpec | undefined {
  if (!path.length) return undefined;
  const key = path.slice(0, 2).join(' ');
  if (path[0] === 'call' && path.length === 2) {
    return manifest.commands.find(command => command.command_id === path[1]);
  }
  if (key === 'operation plan' && path.length === 2) {
    const cmdId = findOptionValue(argv, 'command-id');
    return cmdId ? manifest.commands.find(command => command.command_id === cmdId) : undefined;
  }
  return manifest.commands.find(command => command.cli_path.join(' ') === path.join(' '));
}

export function formatCommandHelp(path: string[], argv: string[]): string | null {
  if (!path.length) return null;
  const spec = resolveHelpSpec(path, argv);
  if (spec) {
    const virtualFile = virtualMultipartFileField(spec);
    const required = new Set(spec.input_schema.required ?? []);
    const entries = Object.entries(spec.input_schema.properties);
    const ordered = [
      ...entries.filter(([k]) => required.has(k)),
      ...entries.filter(([k]) => !required.has(k)),
    ];
    const reqParts = ordered
      .filter(([k]) => required.has(k))
      .map(([k, field]) => `--${k.replaceAll('_', '-')} <${describeFieldExpectation(field, spec.input_schema)}>`);
    if (virtualFile?.required) {
      reqParts.push(`--${virtualFile.field.replaceAll('_', '-')} <string (file path)>`);
    }
    const reqUsage = reqParts.join(' ');
    const alias = singlePrimaryKeyAlias(spec);
    const lines: string[] = [
      `mmos-cli ${spec.cli_path.join(' ')} (${spec.command_id})${spec.title_zh ? ` — ${spec.title_zh}` : ''}`,
      `Domain: ${spec.domain ?? 'annotation'}${spec.group ? ` / ${spec.group}` : ''} | Scope: ${spec.scope} | Risk: ${spec.risk ?? 'read'} | Confirmation: ${spec.confirmation_mode ?? 'none'}`,
      `Usage: mmos-cli ${spec.cli_path.join(' ')}${reqUsage ? ` ${reqUsage}` : ''} [options]`,
    ];
    if (alias) lines.push(`Alias: --id -> --${alias.replaceAll('_', '-')}`);
    if (spec.availability === 'not_enabled') lines.push(`Status: not_enabled — ${disabledHint(spec)}`);
    if (spec.confirmation_mode === 'session') {
      lines.push(`Confirmation: requires ERP Session confirmation via "mmos-cli operation plan --command-id ${spec.command_id} --data @payload.json".`);
    }
    if (ordered.length > 0 || virtualFile) {
      lines.push('', 'Parameters:');
      if (virtualFile?.required) {
        const flag = `--${virtualFile.field.replaceAll('_', '-')}`;
        lines.push(`  ${flag.padEnd(24)} (required) string (file path)`);
      }
      for (const [key, field] of ordered) {
        const flag = `--${key.replaceAll('_', '-')}`;
        const reqTag = required.has(key) ? 'required' : 'optional';
        lines.push(`  ${flag.padEnd(24)} (${reqTag}) ${describeFieldExpectation(field, spec.input_schema)}`);
      }
      if (virtualFile && !virtualFile.required) {
        const flag = `--${virtualFile.field.replaceAll('_', '-')}`;
        lines.push(`  ${flag.padEnd(24)} (optional) string (file path)`);
      }
    }
    const opts = ['--data @file.json|-', '--dry-run'];
    if (spec.risk === 'write') opts.push('--idempotency-key KEY');
    if (spec.pagination_mode === 'offset') opts.push('--page-all', '--max-pages 1..100');
    if (isDownloadSpec(spec)) opts.push('--output PATH', '--overwrite');
    opts.push('--profile NAME', '--json', '--format table');
    lines.push('', `Options: ${opts.join(', ')}`);
    lines.push(`Full schema: mmos-cli schema ${spec.command_id}`);
    return lines.join('\n') + '\n';
  }
  const fullKey = path.join(' ');
  const twoKey = path.slice(0, 2).join(' ');
  const builtin = BUILTIN_HELP[fullKey] ?? BUILTIN_HELP[twoKey] ?? BUILTIN_HELP[path[0]];
  if (builtin) return builtin + '\n';
  return null;
}

function buildFlagKinds(path: string[], spec?: CommandSpec): Map<string, FlagKind> {
  const kinds = new Map<string, FlagKind>([
    ['profile', 'value'],
    ['format', 'value'],
    ['json', 'boolean'],
    ['help', 'boolean'],
  ]);
  if (path.length === 0) kinds.set('version', 'boolean');
  if (spec) {
    kinds.set('data', 'value');
    kinds.set('dry-run', 'boolean');
    if (path.join(' ') === 'operation plan') kinds.set('command-id', 'value');
    if (spec.pagination_mode === 'offset') {
      kinds.set('page-all', 'boolean');
      kinds.set('max-pages', 'value');
    }
    if (spec.risk === 'write') kinds.set('idempotency-key', 'value');
    if (isDownloadSpec(spec)) {
      kinds.set('output', 'value');
      kinds.set('overwrite', 'boolean');
    }
    for (const [key, field] of Object.entries(spec.input_schema.properties)) {
      const flagName = key.replaceAll('_', '-');
      kinds.set(flagName, parameterType(field, spec.input_schema) === 'boolean' ? 'schema-boolean' : 'value');
    }
    const virtualFile = virtualMultipartFileField(spec);
    if (virtualFile) kinds.set(virtualFile.field.replaceAll('_', '-'), 'value');
    const aliasTarget = singlePrimaryKeyAlias(spec);
    if (aliasTarget && path.join(' ') !== 'operation plan') {
      const field = spec.input_schema.properties[aliasTarget];
      kinds.set('id', parameterType(field, spec.input_schema) === 'boolean' ? 'schema-boolean' : 'value');
    }
    return kinds;
  }
  const key = path.slice(0, 2).join(' ');
  if (path[0] === 'schema') {
    kinds.set('domain', 'value');
    kinds.set('search', 'value');
    kinds.set('list', 'boolean');
    kinds.set('replacements', 'boolean');
  } else if (path[0] === 'capabilities' || key === 'scopes list') {
    kinds.set('domain', 'value');
  } else if (key === 'project +brief' || key === 'customer +brief' || key === 'hr +person-brief') {
    kinds.set('id', 'value');
  } else if (key === 'hr +onboarding-today') {
    kinds.set('day', 'value');
  } else if (key === 'finance +overview') {
    kinds.set('date-from', 'value');
    kinds.set('date-to', 'value');
  } else if (key === 'output +summary') {
    kinds.set('project-id', 'value');
    kinds.set('date-from', 'value');
    kinds.set('date-to', 'value');
  } else if (key === 'attendance +month') {
    kinds.set('month', 'value');
    kinds.set('owner-pm-id', 'value');
  } else if (key === 'operating +dashboard') {
    kinds.set('kind', 'value');
    kinds.set('selected-date', 'value');
    kinds.set('custom-end', 'value');
    kinds.set('pm-id', 'value');
    kinds.set('project-ids', 'value');
    kinds.set('group-ids', 'value');
  } else if (key === 'profile add') {
    kinds.set('url', 'value');
  } else if (key === 'profile remove') {
    kinds.set('force', 'boolean');
  } else if (key === 'auth login') {
    kinds.set('no-wait', 'boolean');
    kinds.set('scopes', 'value');
  } else if (key === 'auth wait') {
    kinds.set('request-id', 'value');
  } else if (key === 'file upload-result') {
    kinds.set('idempotency-key', 'value');
  } else if (key === 'operation plan') {
    kinds.set('command-id', 'value');
    kinds.set('data', 'value');
    kinds.set('dry-run', 'boolean');
  } else if (key === 'operation get') {
    kinds.set('id', 'value');
  } else if (key === 'operation execute') {
    kinds.set('id', 'value');
    kinds.set('idempotency-key', 'value');
  } else if (key === 'operation result') {
    kinds.set('command-id', 'value');
    kinds.set('idempotency-key', 'value');
  } else if (key === 'approval review') {
    for (const name of ['task-id', 'decision', 'version', 'reason', 'period-start', 'period-end']) {
      kinds.set(name, 'value');
    }
  }
  return kinds;
}

export function parseCommand(argv: string[]): Parsed {
  if (argv.some(argument => argument.includes('\0'))) {
    throw new CliError('INVALID_PARAMETER', 2, 'Parameters must not contain NUL bytes');
  }
  const { path: initialPath, hasHelp, hasTopLevelVersion } = extractLeadingPath(argv);
  if (hasHelp || hasTopLevelVersion) {
    const flags: Parsed['flags'] = {};
    if (hasHelp) flags.help = true;
    if (hasTopLevelVersion) flags.version = true;
    for (let i = 0; i < argv.length; i++) {
      const parsed = parseFlagToken(argv[i], initialPath.length === 0);
      if (!parsed) continue;
      if (parsed.name === 'json' && !parsed.hasInline) flags.json = true;
      else if (parsed.name === 'format') {
        if (parsed.hasInline) flags.format = parsed.inlineValue ?? '';
        else if (isNextValueToken(argv[i + 1])) flags.format = argv[++i];
      } else if (parsed.name === 'profile') {
        if (parsed.hasInline) flags.profile = parsed.inlineValue ?? '';
        else if (isNextValueToken(argv[i + 1])) flags.profile = argv[++i];
      }
    }
    const format = String(flags.format ?? 'json');
    if (!['json', 'table'].includes(format) || (flags.json && flags.format)) throw new CliError('INVALID_FORMAT');
    return { path: initialPath, params: {}, flags, format };
  }

  // Stage 1: resolve command identity before parsing command-specific flags.
  let spec: CommandSpec | undefined;
  const key = initialPath.slice(0, 2).join(' ');
  if (initialPath[0] === 'call' && initialPath.length === 2) {
    spec = commandSpec(initialPath[1]);
  } else if (key === 'operation plan' && initialPath.length === 2) {
    const cmdId = findOptionValue(argv, 'command-id');
    if (cmdId) spec = commandSpec(cmdId);
  } else {
    spec = manifest.commands.find(command => command.cli_path.join(' ') === initialPath.join(' '));
  }

  // 仅迁移提示：不读取旧 payload，不把旧授权、参数或幂等键转交给新入口。
  if (spec && hasReplacements(spec)) {
    throw new CliError('COMMAND_NOT_ENABLED', 5, disabledHint(spec));
  }

  // Stage 2: strictly parse argv using only global + matched command flags.
  const flagKinds = buildFlagKinds(initialPath, spec);
  const flags: Parsed['flags'] = {};
  const path: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const argument = argv[i];
    const parsedToken = parseFlagToken(argument, initialPath.length === 0);
    if (!parsedToken) {
      path.push(argument);
      continue;
    }
    const { name, hasInline, inlineValue } = parsedToken;
    if (Object.hasOwn(flags, name)) throw new CliError('DUPLICATE_FLAG', 2, `Duplicate flag --${name}`);
    const kind = flagKinds.get(name);
    if (!kind) throw new CliError('UNSUPPORTED_FLAG', 2, unsupportedFlagHint(name, flagKinds, spec));
    if (kind === 'boolean') {
      if (hasInline) throw new CliError('INVALID_FLAG', 2, `Boolean flag --${name} does not accept a value`);
      flags[name] = true;
    } else if (kind === 'schema-boolean') {
      if (hasInline) {
        if (inlineValue !== 'true' && inlineValue !== 'false') {
          throw new CliError('INVALID_FLAG', 2, `Flag --${name} expects true or false`);
        }
        flags[name] = inlineValue === 'true';
      } else {
        const value = argv[i + 1];
        flags[name] = value === 'true' || value === 'false' ? argv[++i] === 'true' : true;
      }
    } else if (hasInline) {
      flags[name] = inlineValue ?? '';
    } else if (isNextValueToken(argv[i + 1])) {
      flags[name] = argv[++i];
    } else {
      throw new CliError('INVALID_FLAG', 2, `Invalid flag --${name}: missing value`);
    }
  }
  if (path.length !== initialPath.length) {
    throw new CliError('UNKNOWN_COMMAND', 2, 'Unexpected positional arguments');
  }
  const format = String(flags.format ?? 'json');
  if (!['json', 'table'].includes(format) || (flags.json && flags.format)) throw new CliError('INVALID_FORMAT');
  if (flags.help || flags.version === true) return { path, params: {}, flags, format };

  let id = spec?.command_id;
  let allowed: string[] = [];
  const params: Record<string, unknown> = {};
  if (id && key !== 'operation plan') {
    const active = commandSpec(id);
    const properties = active.input_schema.properties;
    const aliasTarget = singlePrimaryKeyAlias(active);
    const aliasFlag = aliasTarget?.replaceAll('_', '-');
    allowed = ['data', 'dry-run', ...Object.keys(properties).map(prop => prop.replaceAll('_', '-'))];
    if (aliasTarget && aliasFlag) {
      allowed.push('id');
      if (flags.id !== undefined && flags[aliasFlag] !== undefined) {
        throw new CliError('PARAMETER_CONFLICT', 2, `Cannot specify both --id and --${aliasFlag}; use --${aliasFlag}`);
      }
    }
    if (active.pagination_mode === 'offset') allowed.push('page-all', 'max-pages');
    for (const [name, field] of Object.entries(properties)) {
      const flagName = name.replaceAll('_', '-');
      const value = flags[flagName] !== undefined ? flags[flagName] : (name === aliasTarget ? flags.id : undefined);
      const actualType = parameterType(field, active.input_schema);
      if (value === undefined) continue;
      if (actualType === 'array' || actualType === 'object') {
        try { params[name] = JSON.parse(String(value)); }
        catch { throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${name} (--${flagName}): expected valid JSON ${actualType}`); }
      } else if (actualType === 'integer') {
        params[name] = /^-?\d+$/.test(String(value)) ? Number(value) : NaN;
      } else if (actualType === 'number') {
        params[name] = /^-?\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
      } else {
        params[name] = value;
      }
    }
    const virtualFile = virtualMultipartFileField(active);
    if (virtualFile) {
      const fileFlag = virtualFile.field.replaceAll('_', '-');
      allowed.push(fileFlag);
      if (flags[fileFlag] !== undefined) params[virtualFile.field] = flags[fileFlag];
    }
    if (active.risk === 'write') allowed.push('idempotency-key');
    if (isDownloadSpec(active)) allowed.push('output', 'overwrite');
    if (
      active.domain_idempotency_key &&
      active.domain_idempotency_key.mapping === 'identity' &&
      Object.hasOwn(properties, active.domain_idempotency_key.parameter) &&
      flags['idempotency-key'] !== undefined
    ) {
      const domainKey = active.domain_idempotency_key.parameter;
      params[domainKey] = flags['idempotency-key'];
    }
    if (!flags.data) validateParams(id, params);
  } else if (key === 'operation plan' && path.length === 2) {
    allowed = ['command-id', 'data', 'dry-run'];
    if (typeof flags['command-id'] !== 'string') throw new CliError('MISSING_PARAMETER', 2, 'Required parameter command_id (pass --command-id ID)');
    id = commandSpec(flags['command-id']).command_id;
    const planSpec = commandSpec(id);
    const properties = planSpec.input_schema.properties;
    allowed.push(...Object.keys(properties).map(prop => prop.replaceAll('_', '-')));
    const virtualFile = virtualMultipartFileField(planSpec);
    if (virtualFile) {
      const fileFlag = virtualFile.field.replaceAll('_', '-');
      allowed.push(fileFlag);
      if (flags[fileFlag] !== undefined) params[virtualFile.field] = flags[fileFlag];
    }
    for (const [name, field] of Object.entries(properties)) {
      const flagName = name.replaceAll('_', '-');
      const value = flags[flagName];
      const actualType = parameterType(field, planSpec.input_schema);
      if (value === undefined) continue;
      if (actualType === 'array' || actualType === 'object') {
        try { params[name] = JSON.parse(String(value)); }
        catch { throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${name} (--${flagName}): expected valid JSON ${actualType}`); }
      } else if (actualType === 'integer') {
        params[name] = /^-?\d+$/.test(String(value)) ? Number(value) : NaN;
      } else if (actualType === 'number') {
        params[name] = /^-?\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
      } else {
        params[name] = value;
      }
    }
    if (!flags.data) validateParams(id, params);
  } else {
    if ((key === 'project +brief' || key === 'customer +brief' || key === 'hr +person-brief') && path.length === 2) {
      allowed = ['id'];
      if (!/^\d+$/.test(String(flags.id)) || !Number.isSafeInteger(Number(flags.id)) || Number(flags.id) < 1) throw new CliError('INVALID_PARAMETER', 2, 'Invalid parameter id (--id): expected integer (> 0)');
      params.id = Number(flags.id);
    } else if (key === 'hr +onboarding-today' && path.length === 2) {
      allowed = ['day'];
      if (typeof flags.day === 'string') params.day = flags.day;
    } else if (key === 'finance +overview' && path.length === 2) {
      allowed = ['date-from', 'date-to'];
      if (typeof flags['date-from'] === 'string') params.date_from = flags['date-from'];
      if (typeof flags['date-to'] === 'string') params.date_to = flags['date-to'];
    } else if (key === 'output +summary' && path.length === 2) {
      allowed = ['project-id', 'date-from', 'date-to'];
      if (!/^\d+$/.test(String(flags['project-id'])) || !Number.isSafeInteger(Number(flags['project-id'])) || Number(flags['project-id']) < 1) throw new CliError('INVALID_PARAMETER', 2, 'Invalid parameter project_id (--project-id): expected integer (> 0)');
      params.project_id = Number(flags['project-id']);
      if (typeof flags['date-from'] === 'string') params.date_from = flags['date-from'];
      if (typeof flags['date-to'] === 'string') params.date_to = flags['date-to'];
    } else if (key === 'attendance +month' && path.length === 2) {
      allowed = ['month', 'owner-pm-id'];
      if (typeof flags.month !== 'string' || !/^\d{4}-\d{2}$/.test(flags.month)) throw new CliError('INVALID_PARAMETER', 2, 'Invalid parameter month (--month): expected YYYY-MM');
      params.month = flags.month;
      if (flags['owner-pm-id'] !== undefined) {
        if (!/^\d+$/.test(String(flags['owner-pm-id'])) || !Number.isSafeInteger(Number(flags['owner-pm-id'])) || Number(flags['owner-pm-id']) < 1) throw new CliError('INVALID_PARAMETER', 2, 'Invalid parameter owner_pm_id (--owner-pm-id): expected integer (> 0)');
        params.owner_pm_id = Number(flags['owner-pm-id']);
      }
    } else if (key === 'operating +dashboard' && path.length === 2) {
      allowed = ['kind', 'selected-date', 'custom-end', 'pm-id', 'project-ids', 'group-ids'];
      for (const name of ['kind', 'selected-date', 'custom-end', 'project-ids', 'group-ids']) {
        if (typeof flags[name] === 'string') params[name.replaceAll('-', '_')] = flags[name];
      }
      if (flags['pm-id'] !== undefined) {
        if (!/^\d+$/.test(String(flags['pm-id'])) || !Number.isSafeInteger(Number(flags['pm-id'])) || Number(flags['pm-id']) < 1) throw new CliError('INVALID_PARAMETER', 2, 'Invalid parameter pm_id (--pm-id): expected integer (> 0)');
        params.pm_id = Number(flags['pm-id']);
      }
    } else if (key === 'work +today' && path.length === 2) { /* no arguments */ }
    else if (catalog && key === 'schema sync' && path.length === 2) { /* no command flags */ }
    else if (path[0] === 'schema' && path.length <= 2) {
      allowed = ['domain', 'search', 'list', 'replacements'];
      if (path[1]) commandSpec(path[1]);
    }
    else if (path[0] === 'capabilities' && path.length === 1) { allowed = ['domain']; }
    else if (key === 'scopes list' && path.length === 2) { allowed = ['domain']; }
    else if (['whoami', 'doctor'].includes(path[0]) && path.length === 1) { /* no command flags */ }
    else if (key === 'profile add' && path.length === 3) allowed = ['url'];
    else if (key === 'profile use' && path.length === 3) { /* positional name */ }
    else if (key === 'profile remove' && path.length === 3) allowed = ['force'];
    else if (key === 'profile list' && path.length === 2) { /* no arguments */ }
    else if (key === 'auth login' && path.length === 2) allowed = ['no-wait', 'scopes'];
    else if (key === 'file upload-result' && path.length === 2) {
      allowed = ['idempotency-key'];
      const uploadSpec = commandSpec('file.upload');
      if (!uploadSpec.idempotency_key_schema || !matchesField(uploadSpec.idempotency_key_schema, flags['idempotency-key'], uploadSpec.input_schema)) throw new CliError('INVALID_IDEMPOTENCY_KEY');
    }
    else if (['operation get', 'operation execute'].includes(key) && path.length === 2) {
      allowed = key === 'operation get' ? ['id'] : ['id', 'idempotency-key'];
      if (typeof flags.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(flags.id)) throw new CliError('INVALID_PARAMETER', 2, 'Invalid parameter id (--id): expected UUID');
      if (key === 'operation execute' && (typeof flags['idempotency-key'] !== 'string' || !operationKeyPattern.test(flags['idempotency-key']))) throw new CliError('INVALID_IDEMPOTENCY_KEY');
    }
    else if (key === 'approval review' && path.length === 2) {
      allowed = ['task-id', 'decision', 'version', 'reason', 'period-start', 'period-end'];
      if (!['approve', 'return'].includes(String(flags.decision))) throw new CliError('INVALID_PARAMETER', 2, 'Invalid parameter decision (--decision): expected enum: approve | return');
      for (const name of ['task-id', 'version']) {
        if (!/^\d+$/.test(String(flags[name])) || !Number.isSafeInteger(Number(flags[name])) || Number(flags[name]) < 1) throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${name.replaceAll('-', '_')} (--${name}): expected integer (> 0)`);
        params[name.replaceAll('-', '_')] = Number(flags[name]);
      }
      for (const name of ['reason', 'period-start', 'period-end']) if (flags[name] !== undefined) params[name.replaceAll('-', '_')] = flags[name];
    }
    else if (key === 'operation result' && path.length === 2) {
      allowed = ['command-id', 'idempotency-key'];
      const receiptKey = flags['idempotency-key'];
      if (typeof flags['command-id'] !== 'string' || typeof receiptKey !== 'string') throw new CliError('MISSING_PARAMETER', 2, 'Required parameters --command-id and --idempotency-key');
      const resultSpec = commandSpec(flags['command-id']);
      if (resultSpec.risk !== 'write') throw new CliError('MISSING_PARAMETER');
      // 迁移后可能只保留命令标识。历史回执仍按服务端的原命令和原键查询。
      const validKey = resultSpec.idempotency_key_schema
        ? matchesField(resultSpec.idempotency_key_schema, receiptKey, resultSpec.input_schema)
        : hasReplacements(resultSpec) && operationKeyPattern.test(receiptKey);
      if (!validKey) throw new CliError('INVALID_IDEMPOTENCY_KEY');
    }
    else if (key === 'auth wait' && path.length === 2) allowed = ['request-id'];
    else if (['auth status', 'auth logout', 'skills list'].includes(key) && path.length === 2) { /* no arguments */ }
    else if (key === 'skills read' && path.length === 3) { /* positional skill */ }
    else throw new CliError('UNKNOWN_COMMAND', 2, unknownCommandHint(path));
  }
  for (const flag of Object.keys(flags)) {
    if (![...globalFlags, ...allowed].includes(flag)) throw new CliError('UNSUPPORTED_FLAG', 2, unsupportedFlagHint(flag, flagKinds, spec));
  }
  if (flags['max-pages'] !== undefined && (!/^\d+$/.test(String(flags['max-pages'])) || Number(flags['max-pages']) < 1 || Number(flags['max-pages']) > 100)) throw new CliError('INVALID_MAX_PAGES');
  return { path, id, params, flags, format };
}

export function mergePayload(command: Parsed, payload: unknown): Record<string, unknown> {
  if (!command.id) throw new CliError('UNKNOWN_COMMAND');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new CliError('INVALID_PARAMS');
  if (containsNullByte(payload)) throw new CliError('INVALID_PARAMETER', 2, 'Parameters must not contain NUL bytes');
  const allowFlagOverride = commandSpec(command.id).transport === 'multipart';
  const merged: Record<string, unknown> = { ...payload };
  for (const [key, value] of Object.entries(command.params)) {
    if (!allowFlagOverride && Object.hasOwn(merged, key) && !isDeepStrictEqual(merged[key], value)) {
      throw new CliError('PARAMETER_CONFLICT', 2, `Conflicting parameter ${key}`);
    }
    merged[key] = value;
  }
  validateParams(command.id, merged);
  return merged;
}

export function invocationPayload(command: Parsed, params: Record<string, unknown>) {
  const spec = commandSpec(command.id!);
  if (spec.risk !== 'write') return { params, operation_revision: spec.operation_revision };
  const domainParameter = spec.domain_idempotency_key?.parameter;
  const supplied = command.flags['idempotency-key'];
  const embedded = domainParameter ? params[domainParameter] : undefined;
  if (supplied !== undefined && embedded !== undefined && supplied !== embedded) throw new CliError('IDEMPOTENCY_KEY_CONFLICT');
  const key = supplied ?? embedded;
  if (!spec.idempotency_key_schema || !matchesField(spec.idempotency_key_schema, key, spec.input_schema)) throw new CliError('INVALID_IDEMPOTENCY_KEY');
  return { params, operation_revision: spec.operation_revision, idempotency_key: key };
}

import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { CliError } from './runtime/output.js';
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
const manifestUrl = new URL('./manifest.json', import.meta.url);
// Only the MC Work distribution loads command schemas from a verified per-profile cache.
export const { catalog, ...manifest } = JSON.parse(readFileSync(manifestUrl, 'utf8'));
export function commandSpec(id) {
    const spec = manifest.commands.find(command => command.command_id === id);
    if (!spec)
        throw new CliError('UNKNOWN_COMMAND', 2, 'Use schema to list available operation IDs');
    return spec;
}
function hasReplacements(spec) {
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
export function expandRequestedScopes(requested) {
    if (requested === undefined) {
        // Consent can narrow these scopes. The server checks the employee's current permissions on every call.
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
function resolvedField(field, schema) {
    if (!field.$ref)
        return field;
    const name = field.$ref.replace('#/$defs/', '');
    const resolved = schema.$defs?.[name];
    if (!resolved)
        throw new CliError('UNSUPPORTED_SCHEMA', 6);
    return resolved;
}
function parameterType(field, schema) {
    const resolved = resolvedField(field, schema);
    if (resolved.allOf?.length)
        return parameterType(resolved.allOf[0], schema);
    const union = resolved.anyOf ?? resolved.oneOf;
    if (union) {
        const nonNull = union.find(option => resolvedField(option, schema).type !== 'null');
        return nonNull ? parameterType(nonNull, schema) : undefined;
    }
    return resolved.type;
}
function isValidIsoDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
        return false;
    const [y, m, d] = value.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function matchesFormat(format, value) {
    if (!format)
        return true;
    if (format === 'uuid')
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
    if (format === 'date')
        return isValidIsoDate(value);
    if (format === 'date-time') {
        if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value))
            return false;
        return isValidIsoDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
    }
    if (format === 'time')
        return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value);
    return true;
}
function matchesField(field, value, schema) {
    const resolved = resolvedField(field, schema);
    if (resolved.allOf)
        return resolved.allOf.every(option => matchesField(option, value, schema));
    if (resolved.anyOf)
        return resolved.anyOf.some(option => matchesField(option, value, schema));
    if (resolved.oneOf)
        return resolved.oneOf.filter(option => matchesField(option, value, schema)).length === 1;
    if (resolved.enum && !resolved.enum.includes(value))
        return false;
    if (Object.hasOwn(resolved, 'const') && value !== resolved.const)
        return false;
    if (resolved.type === undefined)
        return true;
    switch (resolved.type) {
        case 'null': return value === null;
        case 'boolean': return typeof value === 'boolean';
        case 'integer': return Number.isSafeInteger(value) &&
            (resolved.minimum === undefined || value >= resolved.minimum) &&
            (resolved.maximum === undefined || value <= resolved.maximum) &&
            (resolved.exclusiveMinimum === undefined || value > resolved.exclusiveMinimum) &&
            (resolved.exclusiveMaximum === undefined || value < resolved.exclusiveMaximum);
        case 'number': return typeof value === 'number' && Number.isFinite(value) &&
            (resolved.minimum === undefined || value >= resolved.minimum) &&
            (resolved.maximum === undefined || value <= resolved.maximum) &&
            (resolved.exclusiveMinimum === undefined || value > resolved.exclusiveMinimum) &&
            (resolved.exclusiveMaximum === undefined || value < resolved.exclusiveMaximum);
        case 'array': return Array.isArray(value) && (resolved.minItems === undefined || value.length >= resolved.minItems) &&
            (resolved.maxItems === undefined || value.length <= resolved.maxItems) && value.every(item => !resolved.items || matchesField(resolved.items, item, schema));
        case 'object': {
            if (!value || typeof value !== 'object' || Array.isArray(value))
                return false;
            const object = value;
            const entries = Object.entries(object);
            if (resolved.minProperties !== undefined && entries.length < resolved.minProperties)
                return false;
            if (resolved.maxProperties !== undefined && entries.length > resolved.maxProperties)
                return false;
            return (resolved.required ?? []).every(key => Object.hasOwn(object, key)) && entries.every(([key, item]) => {
                if (resolved.propertyNames && !matchesField(resolved.propertyNames, key, schema))
                    return false;
                let matchedKnown = false;
                if (resolved.properties && Object.hasOwn(resolved.properties, key)) {
                    matchedKnown = true;
                    if (!matchesField(resolved.properties[key], item, schema))
                        return false;
                }
                if (resolved.patternProperties) {
                    for (const [pattern, patternField] of Object.entries(resolved.patternProperties)) {
                        if (new RegExp(pattern).test(key)) {
                            matchedKnown = true;
                            if (!matchesField(patternField, item, schema))
                                return false;
                        }
                    }
                }
                if (matchedKnown)
                    return true;
                if (resolved.additionalProperties === false)
                    return false;
                if (resolved.additionalProperties && typeof resolved.additionalProperties === 'object') {
                    return matchesField(resolved.additionalProperties, item, schema);
                }
                return true;
            });
        }
        case 'string': return typeof value === 'string' && !value.includes('\0') && (resolved.maxLength === undefined || value.length <= resolved.maxLength) &&
            (resolved.minLength === undefined || value.length >= resolved.minLength) && (!resolved.pattern || new RegExp(resolved.pattern).test(value)) &&
            matchesFormat(resolved.format, value);
        default: throw new CliError('UNSUPPORTED_SCHEMA', 6);
    }
}
export function containsNullByte(value) {
    const stack = [value];
    while (stack.length > 0) {
        const current = stack.pop();
        if (typeof current === 'string') {
            if (current.includes('\0'))
                return true;
        }
        else if (Array.isArray(current)) {
            for (const item of current)
                stack.push(item);
        }
        else if (current && typeof current === 'object') {
            for (const [key, item] of Object.entries(current)) {
                if (key.includes('\0'))
                    return true;
                stack.push(item);
            }
        }
    }
    return false;
}
export function validateParams(id, params) {
    const schema = commandSpec(id).input_schema;
    if (!params || typeof params !== 'object' || Array.isArray(params))
        throw new CliError('INVALID_PARAMS');
    const object = params;
    for (const required of schema.required ?? []) {
        if (!Object.hasOwn(object, required))
            throw new CliError('MISSING_PARAMETER', 2, `Required parameter ${required}`);
    }
    for (const [key, value] of Object.entries(object)) {
        if (key.includes('\0'))
            throw new CliError('INVALID_PARAMETER', 2, 'Parameters must not contain NUL bytes');
        if (!Object.hasOwn(schema.properties, key))
            throw new CliError('UNKNOWN_PARAMETER', 2, `Unknown parameter ${key}`);
        if (containsNullByte(value))
            throw new CliError('INVALID_PARAMETER', 2, `Parameter ${key} must not contain NUL bytes`);
        const field = schema.properties[key];
        if (!matchesField(field, value, schema))
            throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${key}`);
    }
}
const globalFlags = ['profile', 'json', 'format', 'help', 'version'];
const globalValueFlags = new Set(['profile', 'format']);
const globalBooleanFlags = new Set(['json', 'help']);
const operationKeyPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
function extractLeadingPath(argv) {
    const path = [];
    let hasHelp = false;
    let hasTopLevelVersion = false;
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (!token.startsWith('--')) {
            path.push(token);
            continue;
        }
        const name = token.slice(2);
        if (name === 'help') {
            hasHelp = true;
            continue;
        }
        if (name === 'version' && path.length === 0 && (!argv[i + 1] || argv[i + 1].startsWith('--'))) {
            hasTopLevelVersion = true;
            continue;
        }
        if (globalBooleanFlags.has(name))
            continue;
        if (globalValueFlags.has(name)) {
            if (argv[i + 1] === undefined || argv[i + 1].startsWith('--'))
                break;
            i++;
            continue;
        }
        break;
    }
    return { path, hasHelp, hasTopLevelVersion };
}
export function catalogProfile(argv) {
    if (!catalog)
        return null;
    const { path, hasHelp, hasTopLevelVersion } = extractLeadingPath(argv);
    if (hasHelp || hasTopLevelVersion ||
        ['auth', 'profile', 'skills', 'scopes', 'whoami', 'doctor', 'capabilities'].includes(path[0]) ||
        path.join(' ') === 'schema sync')
        return null;
    return { name: findOptionValue(argv, 'profile') };
}
function findOptionValue(argv, optionName) {
    for (let i = 0; i < argv.length; i++) {
        if (argv[i] === `--${optionName}` && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--'))
            return argv[i + 1];
    }
    return undefined;
}
export function singlePrimaryKeyAlias(spec) {
    if (!spec || spec.risk === 'write')
        return undefined;
    const isGet = spec.cli_path[spec.cli_path.length - 1] === 'get' || spec.command_id.endsWith('.get');
    if (!isGet)
        return undefined;
    const properties = spec.input_schema.properties;
    if (Object.hasOwn(properties, 'id'))
        return undefined;
    const required = spec.input_schema.required ?? [];
    if (required.length !== 1)
        return undefined;
    const target = required[0];
    if (!target.endsWith('_id') || !Object.hasOwn(properties, target))
        return undefined;
    return target;
}
function levenshtein(a, b) {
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
function formatSuggestionList(suggestions) {
    const formatted = suggestions.map(flag => `--${flag}`);
    if (formatted.length === 1)
        return `Did you mean ${formatted[0]}?`;
    if (formatted.length === 2)
        return `Did you mean ${formatted[0]} or ${formatted[1]}?`;
    return `Did you mean ${formatted.slice(0, -1).join(', ')} or ${formatted[formatted.length - 1]}?`;
}
function unsupportedFlagHint(flagName, flagKinds, spec) {
    const aliasTarget = singlePrimaryKeyAlias(spec);
    const globalSet = new Set(globalFlags);
    let primaryFlags;
    let commandMetaFlags;
    if (spec) {
        const required = new Set(spec.input_schema.required ?? []);
        const allSchemaFlags = Object.keys(spec.input_schema.properties).map(key => key.replaceAll('_', '-'));
        const requiredFlags = [...required].filter(key => Object.hasOwn(spec.input_schema.properties, key)).map(key => key.replaceAll('_', '-'));
        const optionalFlags = allSchemaFlags.filter(flag => !requiredFlags.includes(flag));
        primaryFlags = [...requiredFlags, ...optionalFlags];
        const primarySet = new Set(primaryFlags);
        commandMetaFlags = [...flagKinds.keys()].filter(flag => !globalSet.has(flag) && !primarySet.has(flag) && !(aliasTarget && flag === 'id'));
    }
    else {
        primaryFlags = [...flagKinds.keys()].filter(flag => !globalSet.has(flag));
        commandMetaFlags = [];
    }
    const searchPool = [...primaryFlags, ...commandMetaFlags];
    const dashed = flagName.toLowerCase().replaceAll('_', '-');
    const compact = dashed.replaceAll('-', '');
    const suggestions = [];
    if (searchPool.includes(dashed)) {
        suggestions.push(dashed);
    }
    if (!suggestions.length) {
        const compactMatch = searchPool.find(cand => cand.replaceAll('-', '') === compact);
        if (compactMatch)
            suggestions.push(compactMatch);
    }
    if (!suggestions.length && primaryFlags.includes(`${dashed}-id`)) {
        suggestions.push(`${dashed}-id`);
    }
    if (!suggestions.length && dashed === 'id') {
        const idFlags = primaryFlags.filter(flag => flag.endsWith('-id'));
        if (idFlags.length > 0)
            suggestions.push(...idFlags.slice(0, 3));
    }
    if (!suggestions.length && dashed.endsWith('-id')) {
        const idFlags = primaryFlags.filter(flag => flag.endsWith('-id'));
        const rankedId = idFlags
            .map(cand => ({ cand, dist: Math.min(levenshtein(dashed, cand), levenshtein(compact, cand.replaceAll('-', ''))) }))
            .filter(item => item.dist <= 2)
            .sort((a, b) => a.dist - b.dist);
        if (rankedId.length > 0) {
            suggestions.push(...rankedId.slice(0, 3).map(item => item.cand));
        }
        else if (idFlags.length === 1) {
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
    if (suggestions.length > 0)
        parts.push(formatSuggestionList(suggestions));
    const listed = primaryFlags.length > 0 ? primaryFlags : commandMetaFlags;
    if (listed.length > 0) {
        const preview = listed.slice(0, 10).map(flag => `--${flag}`).join(', ');
        if (listed.length > 10 && spec) {
            parts.push(`Allowed flags: ${preview}, ... (run "mmos-cli schema ${spec.command_id}" for all flags)`);
        }
        else if (listed.length > 10) {
            parts.push(`Allowed flags: ${preview}, ...`);
        }
        else {
            parts.push(`Allowed flags: ${preview}`);
        }
    }
    else {
        parts.push(`Allowed global flags: ${[...flagKinds.keys()].map(flag => `--${flag}`).join(', ')}`);
    }
    return parts.join(' ');
}
function buildFlagKinds(path, spec) {
    const kinds = new Map([
        ['profile', 'value'],
        ['format', 'value'],
        ['json', 'boolean'],
        ['help', 'boolean'],
    ]);
    if (path.length === 0)
        kinds.set('version', 'boolean');
    if (spec) {
        kinds.set('data', 'value');
        kinds.set('dry-run', 'boolean');
        if (path.join(' ') === 'operation plan')
            kinds.set('command-id', 'value');
        if (spec.pagination_mode === 'offset') {
            kinds.set('page-all', 'boolean');
            kinds.set('max-pages', 'value');
        }
        if (spec.risk === 'write')
            kinds.set('idempotency-key', 'value');
        if (isDownloadSpec(spec)) {
            kinds.set('output', 'value');
            kinds.set('overwrite', 'boolean');
        }
        for (const [key, field] of Object.entries(spec.input_schema.properties)) {
            const flagName = key.replaceAll('_', '-');
            kinds.set(flagName, parameterType(field, spec.input_schema) === 'boolean' ? 'schema-boolean' : 'value');
        }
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
    }
    else if (path[0] === 'capabilities' || key === 'scopes list') {
        kinds.set('domain', 'value');
    }
    else if (key === 'project +brief' || key === 'customer +brief' || key === 'hr +person-brief') {
        kinds.set('id', 'value');
    }
    else if (key === 'hr +onboarding-today') {
        kinds.set('day', 'value');
    }
    else if (key === 'finance +overview') {
        kinds.set('date-from', 'value');
        kinds.set('date-to', 'value');
    }
    else if (key === 'output +summary') {
        kinds.set('project-id', 'value');
        kinds.set('date-from', 'value');
        kinds.set('date-to', 'value');
    }
    else if (key === 'attendance +month') {
        kinds.set('month', 'value');
        kinds.set('owner-pm-id', 'value');
    }
    else if (key === 'operating +dashboard') {
        kinds.set('kind', 'value');
        kinds.set('selected-date', 'value');
        kinds.set('custom-end', 'value');
        kinds.set('pm-id', 'value');
        kinds.set('project-ids', 'value');
        kinds.set('group-ids', 'value');
    }
    else if (key === 'profile add') {
        kinds.set('url', 'value');
    }
    else if (key === 'auth login') {
        kinds.set('no-wait', 'boolean');
        kinds.set('scopes', 'value');
    }
    else if (key === 'auth wait') {
        kinds.set('request-id', 'value');
    }
    else if (key === 'file upload-result') {
        kinds.set('idempotency-key', 'value');
    }
    else if (key === 'operation plan') {
        kinds.set('command-id', 'value');
        kinds.set('data', 'value');
        kinds.set('dry-run', 'boolean');
    }
    else if (key === 'operation get') {
        kinds.set('id', 'value');
    }
    else if (key === 'operation execute') {
        kinds.set('id', 'value');
        kinds.set('idempotency-key', 'value');
    }
    else if (key === 'operation result') {
        kinds.set('command-id', 'value');
        kinds.set('idempotency-key', 'value');
    }
    else if (key === 'approval review') {
        for (const name of ['task-id', 'decision', 'version', 'reason', 'period-start', 'period-end']) {
            kinds.set(name, 'value');
        }
    }
    return kinds;
}
export function parseCommand(argv) {
    if (argv.some(argument => argument.includes('\0'))) {
        throw new CliError('INVALID_PARAMETER', 2, 'Parameters must not contain NUL bytes');
    }
    const { path: initialPath, hasHelp, hasTopLevelVersion } = extractLeadingPath(argv);
    if (hasHelp || hasTopLevelVersion) {
        const flags = {};
        if (hasHelp)
            flags.help = true;
        if (hasTopLevelVersion)
            flags.version = true;
        for (let i = 0; i < argv.length; i++) {
            if (argv[i] === '--json')
                flags.json = true;
            else if (argv[i] === '--format' && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--'))
                flags.format = argv[++i];
        }
        const format = String(flags.format ?? 'json');
        if (!['json', 'table'].includes(format) || (flags.json && flags.format))
            throw new CliError('INVALID_FORMAT');
        return { path: initialPath, params: {}, flags, format };
    }
    // Stage 1: resolve command identity before parsing command-specific flags.
    let spec;
    const key = initialPath.slice(0, 2).join(' ');
    if (initialPath[0] === 'call' && initialPath.length === 2) {
        spec = commandSpec(initialPath[1]);
    }
    else if (key === 'operation plan' && initialPath.length === 2) {
        const cmdId = findOptionValue(argv, 'command-id');
        if (cmdId)
            spec = commandSpec(cmdId);
    }
    else {
        spec = manifest.commands.find(command => command.cli_path.join(' ') === initialPath.join(' '));
    }
    // 仅迁移提示：不读取旧 payload，不把旧授权、参数或幂等键转交给新入口。
    if (spec && hasReplacements(spec)) {
        throw new CliError('COMMAND_NOT_ENABLED', 5, disabledHint(spec));
    }
    // Stage 2: strictly parse argv using only global + matched command flags.
    const flagKinds = buildFlagKinds(initialPath, spec);
    const flags = {};
    const path = [];
    for (let i = 0; i < argv.length; i++) {
        const argument = argv[i];
        if (!argument.startsWith('--')) {
            path.push(argument);
            continue;
        }
        const name = argument.slice(2);
        if (Object.hasOwn(flags, name))
            throw new CliError('DUPLICATE_FLAG');
        const kind = flagKinds.get(name);
        if (!kind)
            throw new CliError('UNSUPPORTED_FLAG', 2, unsupportedFlagHint(name, flagKinds, spec));
        if (kind === 'boolean') {
            flags[name] = true;
        }
        else if (kind === 'schema-boolean') {
            const value = argv[i + 1];
            flags[name] = value === 'true' || value === 'false' ? argv[++i] === 'true' : true;
        }
        else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
            flags[name] = argv[++i];
        }
        else {
            throw new CliError('INVALID_FLAG', 2, `Invalid flag ${name}`);
        }
    }
    if (path.length !== initialPath.length) {
        throw new CliError('UNKNOWN_COMMAND', 2, 'Unexpected positional arguments');
    }
    const format = String(flags.format ?? 'json');
    if (!['json', 'table'].includes(format) || (flags.json && flags.format))
        throw new CliError('INVALID_FORMAT');
    if (flags.help || flags.version === true)
        return { path, params: {}, flags, format };
    let id = spec?.command_id;
    let allowed = [];
    const params = {};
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
        if (active.pagination_mode === 'offset')
            allowed.push('page-all', 'max-pages');
        for (const [name, field] of Object.entries(properties)) {
            const flagName = name.replaceAll('_', '-');
            const value = flags[flagName] !== undefined ? flags[flagName] : (name === aliasTarget ? flags.id : undefined);
            const actualType = parameterType(field, active.input_schema);
            if (value === undefined)
                continue;
            if (actualType === 'array' || actualType === 'object') {
                try {
                    params[name] = JSON.parse(String(value));
                }
                catch {
                    throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${name}`);
                }
            }
            else if (actualType === 'integer') {
                params[name] = /^-?\d+$/.test(String(value)) ? Number(value) : NaN;
            }
            else if (actualType === 'number') {
                params[name] = /^-?\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
            }
            else {
                params[name] = value;
            }
        }
        if (active.risk === 'write')
            allowed.push('idempotency-key');
        if (isDownloadSpec(active))
            allowed.push('output', 'overwrite');
        if (active.domain_idempotency_key &&
            active.domain_idempotency_key.mapping === 'identity' &&
            Object.hasOwn(properties, active.domain_idempotency_key.parameter) &&
            flags['idempotency-key'] !== undefined) {
            const domainKey = active.domain_idempotency_key.parameter;
            params[domainKey] = flags['idempotency-key'];
        }
        if (!flags.data)
            validateParams(id, params);
    }
    else if (key === 'operation plan' && path.length === 2) {
        allowed = ['command-id', 'data', 'dry-run'];
        if (typeof flags['command-id'] !== 'string')
            throw new CliError('MISSING_PARAMETER');
        id = commandSpec(flags['command-id']).command_id;
        const properties = commandSpec(id).input_schema.properties;
        allowed.push(...Object.keys(properties).map(prop => prop.replaceAll('_', '-')));
        for (const [name, field] of Object.entries(properties)) {
            const value = flags[name.replaceAll('_', '-')];
            const actualType = parameterType(field, commandSpec(id).input_schema);
            if (value === undefined)
                continue;
            if (actualType === 'array' || actualType === 'object') {
                try {
                    params[name] = JSON.parse(String(value));
                }
                catch {
                    throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${name}`);
                }
            }
            else if (actualType === 'integer') {
                params[name] = /^-?\d+$/.test(String(value)) ? Number(value) : NaN;
            }
            else if (actualType === 'number') {
                params[name] = /^-?\d+(?:\.\d+)?$/.test(String(value)) ? Number(value) : NaN;
            }
            else {
                params[name] = value;
            }
        }
        if (!flags.data)
            validateParams(id, params);
    }
    else {
        if ((key === 'project +brief' || key === 'customer +brief' || key === 'hr +person-brief') && path.length === 2) {
            allowed = ['id'];
            if (!/^\d+$/.test(String(flags.id)) || !Number.isSafeInteger(Number(flags.id)) || Number(flags.id) < 1)
                throw new CliError('INVALID_PARAMETER');
            params.id = Number(flags.id);
        }
        else if (key === 'hr +onboarding-today' && path.length === 2) {
            allowed = ['day'];
            if (typeof flags.day === 'string')
                params.day = flags.day;
        }
        else if (key === 'finance +overview' && path.length === 2) {
            allowed = ['date-from', 'date-to'];
            if (typeof flags['date-from'] === 'string')
                params.date_from = flags['date-from'];
            if (typeof flags['date-to'] === 'string')
                params.date_to = flags['date-to'];
        }
        else if (key === 'output +summary' && path.length === 2) {
            allowed = ['project-id', 'date-from', 'date-to'];
            if (!/^\d+$/.test(String(flags['project-id'])) || !Number.isSafeInteger(Number(flags['project-id'])) || Number(flags['project-id']) < 1)
                throw new CliError('INVALID_PARAMETER');
            params.project_id = Number(flags['project-id']);
            if (typeof flags['date-from'] === 'string')
                params.date_from = flags['date-from'];
            if (typeof flags['date-to'] === 'string')
                params.date_to = flags['date-to'];
        }
        else if (key === 'attendance +month' && path.length === 2) {
            allowed = ['month', 'owner-pm-id'];
            if (typeof flags.month !== 'string' || !/^\d{4}-\d{2}$/.test(flags.month))
                throw new CliError('INVALID_PARAMETER');
            params.month = flags.month;
            if (flags['owner-pm-id'] !== undefined) {
                if (!/^\d+$/.test(String(flags['owner-pm-id'])) || !Number.isSafeInteger(Number(flags['owner-pm-id'])) || Number(flags['owner-pm-id']) < 1)
                    throw new CliError('INVALID_PARAMETER');
                params.owner_pm_id = Number(flags['owner-pm-id']);
            }
        }
        else if (key === 'operating +dashboard' && path.length === 2) {
            allowed = ['kind', 'selected-date', 'custom-end', 'pm-id', 'project-ids', 'group-ids'];
            for (const name of ['kind', 'selected-date', 'custom-end', 'project-ids', 'group-ids']) {
                if (typeof flags[name] === 'string')
                    params[name.replaceAll('-', '_')] = flags[name];
            }
            if (flags['pm-id'] !== undefined) {
                if (!/^\d+$/.test(String(flags['pm-id'])) || !Number.isSafeInteger(Number(flags['pm-id'])) || Number(flags['pm-id']) < 1)
                    throw new CliError('INVALID_PARAMETER');
                params.pm_id = Number(flags['pm-id']);
            }
        }
        else if (key === 'work +today' && path.length === 2) { /* no arguments */ }
        else if (catalog && key === 'schema sync' && path.length === 2) { /* no command flags */ }
        else if (path[0] === 'schema' && path.length <= 2) {
            allowed = ['domain', 'search', 'list', 'replacements'];
            if (path[1])
                commandSpec(path[1]);
        }
        else if (path[0] === 'capabilities' && path.length === 1) {
            allowed = ['domain'];
        }
        else if (key === 'scopes list' && path.length === 2) {
            allowed = ['domain'];
        }
        else if (['whoami', 'doctor'].includes(path[0]) && path.length === 1) { /* no command flags */ }
        else if (key === 'profile add' && path.length === 3)
            allowed = ['url'];
        else if (key === 'profile use' && path.length === 3) { /* positional name */ }
        else if (key === 'profile list' && path.length === 2) { /* no arguments */ }
        else if (key === 'auth login' && path.length === 2)
            allowed = ['no-wait', 'scopes'];
        else if (key === 'file upload-result' && path.length === 2) {
            allowed = ['idempotency-key'];
            const uploadSpec = commandSpec('file.upload');
            if (!uploadSpec.idempotency_key_schema || !matchesField(uploadSpec.idempotency_key_schema, flags['idempotency-key'], uploadSpec.input_schema))
                throw new CliError('INVALID_IDEMPOTENCY_KEY');
        }
        else if (['operation get', 'operation execute'].includes(key) && path.length === 2) {
            allowed = key === 'operation get' ? ['id'] : ['id', 'idempotency-key'];
            if (typeof flags.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(flags.id))
                throw new CliError('INVALID_PARAMETER');
            if (key === 'operation execute' && (typeof flags['idempotency-key'] !== 'string' || !operationKeyPattern.test(flags['idempotency-key'])))
                throw new CliError('INVALID_IDEMPOTENCY_KEY');
        }
        else if (key === 'approval review' && path.length === 2) {
            allowed = ['task-id', 'decision', 'version', 'reason', 'period-start', 'period-end'];
            if (!['approve', 'return'].includes(String(flags.decision)))
                throw new CliError('INVALID_PARAMETER');
            for (const name of ['task-id', 'version']) {
                if (!/^\d+$/.test(String(flags[name])) || !Number.isSafeInteger(Number(flags[name])) || Number(flags[name]) < 1)
                    throw new CliError('INVALID_PARAMETER');
                params[name.replaceAll('-', '_')] = Number(flags[name]);
            }
            for (const name of ['reason', 'period-start', 'period-end'])
                if (flags[name] !== undefined)
                    params[name.replaceAll('-', '_')] = flags[name];
        }
        else if (key === 'operation result' && path.length === 2) {
            allowed = ['command-id', 'idempotency-key'];
            const receiptKey = flags['idempotency-key'];
            if (typeof flags['command-id'] !== 'string' || typeof receiptKey !== 'string')
                throw new CliError('MISSING_PARAMETER');
            const resultSpec = commandSpec(flags['command-id']);
            if (resultSpec.risk !== 'write')
                throw new CliError('MISSING_PARAMETER');
            // 迁移后可能只保留命令标识。历史回执仍按服务端的原命令和原键查询。
            const validKey = resultSpec.idempotency_key_schema
                ? matchesField(resultSpec.idempotency_key_schema, receiptKey, resultSpec.input_schema)
                : hasReplacements(resultSpec) && operationKeyPattern.test(receiptKey);
            if (!validKey)
                throw new CliError('INVALID_IDEMPOTENCY_KEY');
        }
        else if (key === 'auth wait' && path.length === 2)
            allowed = ['request-id'];
        else if (['auth status', 'auth logout', 'skills list'].includes(key) && path.length === 2) { /* no arguments */ }
        else if (key === 'skills read' && path.length === 3) { /* positional skill */ }
        else
            throw new CliError('UNKNOWN_COMMAND');
    }
    for (const flag of Object.keys(flags)) {
        if (![...globalFlags, ...allowed].includes(flag))
            throw new CliError('UNSUPPORTED_FLAG', 2, unsupportedFlagHint(flag, flagKinds, spec));
    }
    if (flags['max-pages'] !== undefined && (!/^\d+$/.test(String(flags['max-pages'])) || Number(flags['max-pages']) < 1 || Number(flags['max-pages']) > 100))
        throw new CliError('INVALID_MAX_PAGES');
    return { path, id, params, flags, format };
}
export function mergePayload(command, payload) {
    if (!command.id)
        throw new CliError('UNKNOWN_COMMAND');
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        throw new CliError('INVALID_PARAMS');
    if (containsNullByte(payload))
        throw new CliError('INVALID_PARAMETER', 2, 'Parameters must not contain NUL bytes');
    const allowFlagOverride = commandSpec(command.id).transport === 'multipart';
    const merged = { ...payload };
    for (const [key, value] of Object.entries(command.params)) {
        if (!allowFlagOverride && Object.hasOwn(merged, key) && !isDeepStrictEqual(merged[key], value)) {
            throw new CliError('PARAMETER_CONFLICT', 2, `Conflicting parameter ${key}`);
        }
        merged[key] = value;
    }
    validateParams(command.id, merged);
    return merged;
}
export function invocationPayload(command, params) {
    const spec = commandSpec(command.id);
    if (spec.risk !== 'write')
        return { params, operation_revision: spec.operation_revision };
    const domainParameter = spec.domain_idempotency_key?.parameter;
    const supplied = command.flags['idempotency-key'];
    const embedded = domainParameter ? params[domainParameter] : undefined;
    if (supplied !== undefined && embedded !== undefined && supplied !== embedded)
        throw new CliError('IDEMPOTENCY_KEY_CONFLICT');
    const key = supplied ?? embedded;
    if (!spec.idempotency_key_schema || !matchesField(spec.idempotency_key_schema, key, spec.input_schema))
        throw new CliError('INVALID_IDEMPOTENCY_KEY');
    return { params, operation_revision: spec.operation_revision, idempotency_key: key };
}

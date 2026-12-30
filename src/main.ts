#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { BUNDLED_SKILLS, parseCommand, catalog, catalogProfile, findOptionValue, formatCommandHelp, manifest, commandSpec, disabledHelp, filterManifest, isDownloadSpec, listScopes, mergePayload, replacementGuide, validateParams, invocationPayload, type Parsed } from './commands.js';
import { MarketCatalog } from './runtime/catalog.js';
import { runDoctor } from './runtime/doctor.js';
import { CliError, result, failure, render, type Envelope } from './runtime/output.js';
import { configDir, ProfileStore } from './runtime/profile.js';
import { HttpClient } from './runtime/http.js';
import { evaluateCliUpdate } from './runtime/version.js';
import { CredentialStore } from './auth/credentials.js';
import { shortcut } from './shortcuts.js';
import { Session } from './auth/session.js';

import { operation, requireConfirmation, requireEnabled, reviewCommand } from './operations.js';

const skills: readonly string[] = BUNDLED_SKILLS;
async function readCliVersion(): Promise<string> {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  return version;
}
const productionOrigin = catalog ? 'https://mmos.muchenai.com' : undefined;
const help = `mmos-cli — employee-delegated MMOS client

${productionOrigin ? `首次使用默认连接正式环境 prod（${productionOrigin}），已有环境保持不变。用 profile list 查看当前地址。\n` : ''}profile add NAME --url URL | profile list | profile use NAME | profile remove NAME [--force]
auth login [--no-wait] [--scopes SCOPE_OR_PRESET,...] | auth wait [--request-id ID] | auth status | auth logout
默认申请全部已开放的 CLI 操作（含写入和敏感读取），实际访问受账号实时权限和网页授权限制。
仅申请普通只读权限可用 auth login --scopes all:read，限定项目查询可用 auth login --scopes project:read。
whoami | doctor | capabilities [--domain DOMAIN] | scopes list [--domain DOMAIN]
${catalog ? 'schema sync  登录后同步命令清单，供离线查询和参数预检使用。\n' : ''}schema [ID] [--domain DOMAIN] [--search TEXT] [--list] [--replacements] | skills list | skills read NAME
--replacements 离线列出旧命令的正式入口和新参数，不转换或执行旧请求。
project list [--search TEXT] [--limit 1..100] [--offset N] [--page-all] [--max-pages 1..100]
project get --id ID | quotation context --project-id ID
project +brief --id ID | work +today | output +summary --project-id ID | attendance +month --month YYYY-MM | operating +dashboard | finance +overview | customer +brief --id ID | hr +person-brief --id ID | hr +onboarding-today
file download --id ID [--requirement-id ID | --application-id ID [--submission-round N]] [--preview true] --output PATH [--overwrite]
file upload --project-id ID --purpose PURPOSE --file PATH --idempotency-key KEY
file upload --purpose REQUIREMENT_ATTACHMENT --file PATH --idempotency-key KEY
file upload-result --idempotency-key KEY
Operations and their flags are listed by schema. Boolean filters accept true/false.
call ID --data @file.json|- [--idempotency-key KEY] [--dry-run]
operation plan --command-id ID --data @payload.json
operation get --id UUID
operation execute --id UUID --idempotency-key KEY
operation result --command-id ID --idempotency-key KEY
approval review --task-id ID --version N --decision approve|return [--reason TEXT]

Global options --profile NAME, --json (default), --format table, --help (-h), --version (-v).
Subcommand help: mmos-cli <subcommand> --help. Both --flag value and --flag=value are supported.
Business commands support --data @file.json|- and local-only --dry-run.
Exit codes 0 success, 2 arguments, 3 login, 4 permission, 5 conflict,
6 transport/local failure or unknown execution outcome, 10 Session confirmation required, 11 async job accepted, 12 partial or truncated result.
Authentication requires OS secure storage (Windows CurrentUser DPAPI, macOS Keychain, or Linux Secret Service). MMOS_CLI_HOME selects the config directory.
`;

async function payload(command: Parsed): Promise<Record<string, unknown>> {
  const source = command.flags.data;
  if (!source) return command.params;
  if (typeof source !== 'string' || !(source === '-' || source.startsWith('@'))) throw new CliError('INVALID_DATA_SOURCE', 2, 'Use --data @file.json or --data -');
  let text = '';
  if (source === '-') {
    try {
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) {
        text += chunk;
        if (text.length > 1_000_000) throw new CliError('PAYLOAD_TOO_LARGE');
      }
    } catch (error) {
      if (error instanceof CliError) throw error;
      throw new CliError('DATA_FILE_UNREADABLE', 2, 'Failed to read JSON input from stdin');
    }
  } else {
    const filePath = source.slice(1);
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error instanceof CliError) throw error;
      const code = (error as NodeJS.ErrnoException)?.code;
      throw new CliError('DATA_FILE_UNREADABLE', 2, `Cannot read --data file "${filePath}"${code ? ` (${code})` : ''}`);
    }
  }
  if (text.length > 1_000_000) throw new CliError('PAYLOAD_TOO_LARGE');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : '';
    throw new CliError('INVALID_JSON_INPUT', 2, `Invalid JSON in --data ${source === '-' ? 'stdin' : source.slice(1)}${detail}`);
  }
  return mergePayload(command, parsed);
}

interface Page { count: number; items: unknown[]; has_more: boolean; next_offset: number | null; pages_read: number; truncated: boolean }
async function invoke(command: Parsed, params: Record<string, unknown>, session: Session): Promise<Envelope> {
  const spec = commandSpec(command.id!);
  const send = async (value: Record<string, unknown>) => {
    const body = invocationPayload(command, value);
    const options = 'idempotency_key' in body ? { executionContext: { commandId: spec.command_id, idempotencyKey: String(body.idempotency_key) } } : undefined;
    return session.request<Page>(`/api/v1/assistant/commands/${spec.command_id}/invoke`, body, options);
  };
  const response = await send(params);
  if (spec.async_mode === 'job') process.exitCode = 11;
  if (spec.pagination_mode !== 'offset' || !command.flags['page-all']) return response;
  const page = response.data;
  if (!page || !Array.isArray(page.items) || typeof page.has_more !== 'boolean') throw new CliError('PROTOCOL_MISMATCH', 6);
  const merged: Page = { ...page, items: [...page.items], pages_read: 1, truncated: false };
  const maximum = Number(command.flags['max-pages'] ?? 10);
  let offset = Number(params.offset ?? 0);
  while (merged.has_more && merged.pages_read < maximum) {
    try {
      if (!Number.isSafeInteger(merged.next_offset) || merged.next_offset! <= offset || merged.next_offset! > 100000) throw new CliError('INVALID_PAGINATION', 6);
      offset = merged.next_offset!;
      const next = await send({ ...params, offset });
      if (!next.data || !Array.isArray(next.data.items) || typeof next.data.has_more !== 'boolean') throw new CliError('PROTOCOL_MISMATCH', 6);
      merged.items.push(...next.data.items);
      merged.has_more = next.data.has_more;
      merged.next_offset = next.data.next_offset;
      merged.count = next.data.count;
      merged.pages_read++;
      response.meta = next.meta;
    } catch (error) {
      merged.truncated = true;
      const partial = { ...response, ok: false, data: merged, error: { type: 'partial_result', code: 'PARTIAL_RESULT', retryable: false, hint: 'A later page failed. Available data and the next offset are preserved' } };
      throw new CliError(error instanceof CliError ? error.code : 'PARTIAL_RESULT', 12, 'Partial result', partial);
    }
  }
  merged.truncated = merged.has_more;
  response.data = merged;
  if (merged.truncated) process.exitCode = 12;
  return response;
}

const profiles = new ProfileStore(configDir(), productionOrigin);
async function run(command: Parsed, selectedProfile?: { name: string; origin: string }): Promise<Envelope> {
  if (command.path[0] === 'schema' && command.path[1] !== 'sync') {
    const replacements = command.flags.replacements === true;
    if (command.path[1]) {
      const spec = commandSpec(command.path[1]);
      return result(replacements ? replacementGuide([spec]) : spec);
    }
    const domain = typeof command.flags.domain === 'string' ? command.flags.domain : undefined;
    const search = typeof command.flags.search === 'string' ? command.flags.search : undefined;
    const list = command.flags.list === true;
    return result(domain || search || list || replacements ? filterManifest({ domain, search, list, replacements }) : manifest);
  }
  if (command.path.join(' ') === 'scopes list') {
    return result(listScopes(typeof command.flags.domain === 'string' ? command.flags.domain : undefined));
  }
  if (command.path[0] === 'skills') {
    if (command.path[1] === 'list') return result({ items: skills });
    const name = command.path[2];
    if (!skills.includes(name)) throw new CliError('SKILL_NOT_FOUND');
    return result({ name, content: await readFile(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8') });
  }
  if (command.id) {
    const params = await payload(command);
    validateParams(command.id, params);
    requireEnabled(command.id);
    const active = commandSpec(command.id);
    const isPlan = command.path.join(' ') === 'operation plan';
    const sensitiveDryRun = command.flags['dry-run'] && active.confirmation_mode === 'session';
    if (!isPlan && !sensitiveDryRun) requireConfirmation(command.id);
    const invocation = isPlan || sensitiveDryRun ? { params, operation_revision: active.operation_revision } : invocationPayload(command, params);
    if (command.flags['dry-run']) return result({ command_id: command.id, ...invocation, dry_run: true });
    if (isDownloadSpec(active) && typeof command.flags.output !== 'string') throw new CliError('OUTPUT_REQUIRED');
    command.params = params;
  }
  if (command.path[0] === 'profile') {
    const [, action, name] = command.path;
    if (action === 'list') return result(await profiles.load());
    if (action === 'add') {
      if (!command.flags.url) throw new CliError('URL_REQUIRED');
      await profiles.add(name, String(command.flags.url));
    } else if (action === 'remove') {
      const current = await profiles.load(false);
      const existing = current.profiles[name];
      if (!existing) throw new CliError('PROFILE_NOT_FOUND', 2, `Profile "${name}" does not exist in local configuration`);
      if (!command.flags.force) {
        let hasActiveGrant = false;
        try {
          const store = new CredentialStore(profiles.directory, name, existing.origin);
          const creds = await store.load();
          hasActiveGrant = Boolean(creds && (creds.tokens || creds.pending) && !creds.auth_invalid);
        } catch {
          // If OS secure store cannot be read, require explicit --force rather than silently dropping profile state.
          hasActiveGrant = true;
        }
        if (hasActiveGrant) {
          throw new CliError(
            'LOGOUT_REQUIRED',
            3,
            `Profile "${name}" still has local credentials. Run "mmos-cli auth logout --profile ${name}" first, or pass --force to remove the profile config without revoking the remote grant`,
          );
        }
      }
      await profiles.remove(name);
    } else await profiles.use(name);
    return result(await profiles.load());
  }
  if (command.path[0] === 'doctor') {
    return runDoctor({
      profiles,
      requestedProfile: typeof command.flags.profile === 'string' ? command.flags.profile : undefined,
      selectedProfile,
      cliVersion: await readCliVersion(),
      catalog,
    });
  }
  const selected = selectedProfile ?? await profiles.select(typeof command.flags.profile === 'string' ? command.flags.profile : undefined);
  const cliVersion = await readCliVersion();
  const distribution: 'market' | 'standalone' = catalog ? 'market' : 'standalone';
  const session = new Session(
    new HttpClient(selected.origin, undefined, { version: cliVersion, distribution }),
    new CredentialStore(profiles.directory, selected.name, selected.origin),
  );
  const cache = catalog && new MarketCatalog(catalog, profiles.directory, selected.name, selected.origin);
  if (cache && command.path.join(' ') === 'schema sync') return cache.sync(session);
  if (command.path[0] === 'auth') {
    if (command.path[1] === 'status') return session.status();
    if (command.path[1] === 'logout') return session.logout();
    if (command.path[1] === 'login') {
      const login = await session.login(typeof command.flags.scopes === 'string' ? command.flags.scopes.split(',').map(scope => scope.trim()) : undefined);
      if (command.flags['no-wait']) return login;
      process.stderr.write(JSON.stringify(login.data) + '\n');
    }
    const paired = await session.wait(typeof command.flags['request-id'] === 'string' ? command.flags['request-id'] : undefined);
    if (cache) {
      const pairedData = paired.data && typeof paired.data === 'object' ? paired.data as Record<string, unknown> : {};
      try {
        await cache.sync(session);
        return { ...paired, data: { ...pairedData, schema_synced: true } };
      } catch (error) {
        // The grant has already been saved. Never repeat a successful pairing on sync failure.
        const syncErrorCode = failure(error).envelope.error?.code ?? 'LOCAL_FAILURE';
        process.stderr.write(`登录成功，命令清单同步失败（${syncErrorCode}），请运行 mmos-cli schema sync\n`);
        return { ...paired, data: { ...pairedData, schema_synced: false, schema_sync_error: syncErrorCode } };
      }
    }
    return paired;
  }
  if (command.path.join(' ') === 'approval review') {
    const id = await reviewCommand(command, session);
    validateParams(id, command.params);
    requireConfirmation(id);
  }
  if (command.path.join(' ') === 'file upload-result') return session.request('/api/v1/assistant/files/uploads/lookup', { idempotency_key: command.flags['idempotency-key'] });
  if (command.path[0] === 'operation') return operation(command, session);
  if (command.path[0] === 'whoami') {
    const status = await session.status();
    if (session.http.lastServerVersionInfo && status.data && typeof status.data === 'object' && !Array.isArray(status.data)) {
      return {
        ...status,
        data: {
          ...(status.data as Record<string, unknown>),
          update: evaluateCliUpdate(cliVersion, distribution, session.http.lastServerVersionInfo),
        },
      };
    }
    return status;
  }
  if (command.path[0] === 'capabilities') {
    const query = typeof command.flags.domain === 'string' ? `?domain=${encodeURIComponent(command.flags.domain)}` : '';
    return session.request(`/api/v1/assistant/commands${query}`);
  }
  if (['+brief', '+today', '+summary', '+month', '+dashboard', '+overview', '+person-brief', '+onboarding-today'].includes(command.path[1] ?? '')) {
    const shortcutKind = command.path[0] === 'hr' ? command.path[1] : command.path[0];
    const data = await shortcut(shortcutKind, command.params, async (id, params) => {
      const spec = commandSpec(id);
      const response = await session.request(`/api/v1/assistant/commands/${id}/invoke`, {params, operation_revision:spec.operation_revision});
      return response.data;
    });
    if (data.partial) process.exitCode = 12;
    return result(data);
  }
  if (command.id) {
    const active = commandSpec(command.id);
    if (isDownloadSpec(active)) {
      if (typeof command.flags.output !== 'string') throw new CliError('OUTPUT_REQUIRED');
      if (command.id === 'file.download') {
        const hasExtendedParams =
          command.params.requirement_id != null ||
          command.params.application_id != null ||
          command.params.submission_round != null ||
          command.params.preview === true;
        if (!hasExtendedParams) {
          return result(await session.download(Number(command.params.id), command.flags.output, command.flags.overwrite === true));
        }
      }
      return result(await session.downloadCommand(command.id, command.params, active.operation_revision, command.flags.output, command.flags.overwrite === true));
    }
    if (active.transport === 'multipart') {
      const idempotencyKey = String(invocationPayload(command, command.params).idempotency_key);
      if (command.id === 'file.upload') return session.upload(command.params, idempotencyKey);
      return session.uploadCommand(command.id, command.params, idempotencyKey);
    }
    return invoke(command, command.params, session);
  }
  throw new CliError('UNKNOWN_COMMAND');
}

try {
  const argv = process.argv.length === 2 ? ['--help'] : process.argv.slice(2);
  const target = catalogProfile(argv);
  const selected = target ? await profiles.select(target.name) : undefined;
  if (catalog && selected) {
    manifest.commands = await new MarketCatalog(catalog, profiles.directory, selected.name, selected.origin).read();
  }
  const command = parseCommand(argv);
  if (command.flags.help) {
    if (catalog && command.path.length > 0 && manifest.commands.length === 0) {
      try {
        const helpProfile = await profiles.select(findOptionValue(argv, 'profile'));
        manifest.commands = await new MarketCatalog(catalog, profiles.directory, helpProfile.name, helpProfile.origin).read();
      } catch {
        // Best-effort offline fallback: never fail --help if profile or cache is not ready yet.
      }
    }
    const subcommandHelp = command.path.length > 0 ? formatCommandHelp(command.path, argv) : null;
    process.stdout.write(subcommandHelp ?? (help + '\n停用命令\n' + disabledHelp + '\n'));
  } else if (command.flags.version === true) {
    process.stdout.write(`${await readCliVersion()}\n`);
  } else process.stdout.write(render(await run(command, selected), command.format) + '\n');
} catch (error) {
  const failed = failure(error);
  process.exitCode = failed.exitCode;
  process.stdout.write(JSON.stringify(failed.envelope) + '\n');
}

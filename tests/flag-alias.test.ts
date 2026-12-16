import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { commandSpec, mergePayload, parseCommand, singlePrimaryKeyAlias } from '../src/commands.js';

const execute = promisify(execFile);
const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function runCli(argv: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'mmos-alias-'));
  dirs.push(dir);
  try {
    return { ...(await execute(process.execPath, [entry, ...argv], { env: { ...process.env, MMOS_CLI_HOME: dir } })), code: 0 };
  } catch (error) {
    return error as { stdout: string; stderr: string; code: number };
  }
}

describe('single primary-key get --id alias & UNSUPPORTED_FLAG hints', () => {
  it.each([
    [['output', 'jobs', 'get'], 'output.jobs.get', 'job_id', 854],
    [['call', 'output.jobs.get'], 'output.jobs.get', 'job_id', 854],
    [['customer', 'get'], 'customer.get', 'customer_id', 12],
    [['hr', 'person', 'get'], 'hr.person.get', 'person_id', 42],
    [['billing-application', 'get'], 'billing-application.get', 'application_id', 9],
    [['settlement', 'invoices', 'get'], 'settlement.invoices.get', 'invoice_id', 33],
    [['attendance', 'months', 'get'], 'attendance.months.get', 'month_id', 18],
    [['bank-account', 'get'], 'bank-account.get', 'account_id', 5],
    [['bank-import', 'get'], 'bank-import.get', 'batch_id', 77],
    [['hr', 'renewal', 'get'], 'hr.renewal.get', 'renewal_id', 61],
    [['integration', 'candidate-sync', 'get'], 'integration.candidate-sync.get', 'job_id', '11111111-1111-4111-8111-111111111111'],
  ] as const)('maps --id alias to %s primary key %s while preserving explicit flag compatibility', (prefix, expectedId, targetKey, value) => {
    const canonicalFlag = `--${targetKey.replaceAll('_', '-')}`;
    const viaAlias = parseCommand([...prefix, '--id', String(value)]);
    expect(viaAlias.id).toBe(expectedId);
    expect(viaAlias.params).toEqual({ [targetKey]: value });

    const viaCanonical = parseCommand([...prefix, canonicalFlag, String(value)]);
    expect(viaCanonical.id).toBe(expectedId);
    expect(viaCanonical.params).toEqual({ [targetKey]: value });
  });

  it('preserves optional flags alongside --id alias and rejects conflicting --id with canonical flag', () => {
    const parsed = parseCommand(['output', 'jobs', 'get', '--id', '854', '--limit', '10', '--offset', '20']);
    expect(parsed.params).toEqual({ job_id: 854, limit: 10, offset: 20 });

    expect(() => parseCommand(['output', 'jobs', 'get', '--id', '854', '--job-id', '854'])).toThrowError(
      expect.objectContaining({
        code: 'PARAMETER_CONFLICT',
        exitCode: 2,
        message: expect.stringContaining('--job-id'),
      }),
    );

    const withData = parseCommand(['output', 'jobs', 'get', '--id', '854', '--data', '-']);
    expect(mergePayload(withData, { limit: 5 })).toEqual({ job_id: 854, limit: 5 });
    expect(() => mergePayload(withData, { job_id: 999 })).toThrowError(
      expect.objectContaining({ code: 'PARAMETER_CONFLICT', exitCode: 2 }),
    );
  });

  it('does not alias --id on composite-key get, non-get list, or write commands and suggests valid flags', () => {
    expect(singlePrimaryKeyAlias(commandSpec('project.get'))).toBeUndefined();
    expect(singlePrimaryKeyAlias(commandSpec('project.billing-application.get'))).toBeUndefined();
    expect(singlePrimaryKeyAlias(commandSpec('hr.person.monthly-cost-label.get'))).toBeUndefined();
    expect(singlePrimaryKeyAlias(commandSpec('hr.historical-contract.update'))).toBeUndefined();

    expect(() => parseCommand(['project', 'billing-application', 'get', '--id', '9'])).toThrowError(
      expect.objectContaining({
        code: 'UNSUPPORTED_FLAG',
        exitCode: 2,
        message: expect.stringMatching(/Did you mean --project-id or --application-id\?.*Allowed flags:.*--project-id.*--application-id/),
      }),
    );

    expect(() => parseCommand(['hr', 'person', 'assignments', 'list', '--id', '7'])).toThrowError(
      expect.objectContaining({
        code: 'UNSUPPORTED_FLAG',
        exitCode: 2,
        message: expect.stringMatching(/Did you mean --person-id\?.*Allowed flags:.*--person-id/),
      }),
    );

    expect(() => parseCommand(['output', '+summary', '--id', '7'])).toThrowError(
      expect.objectContaining({
        code: 'UNSUPPORTED_FLAG',
        exitCode: 2,
        message: expect.stringMatching(/Did you mean --project-id\?.*Allowed flags:.*--project-id/),
      }),
    );

    expect(() => parseCommand(['hr', 'historical-contract', 'update', '--id', '9'])).toThrowError(
      expect.objectContaining({
        code: 'UNSUPPORTED_FLAG',
        exitCode: 2,
        message: expect.stringContaining('Did you mean --contract-id?'),
      }),
    );
  });

  it('provides Did you mean suggestions and allowed flag list for typos, underscores, and unknown flags', () => {
    for (const badFlag of ['--job_id', '--jbo-id', '--job', '--jobid', '--jobs-id']) {
      expect(() => parseCommand(['output', 'jobs', 'get', badFlag, '854'])).toThrowError(
        expect.objectContaining({
          code: 'UNSUPPORTED_FLAG',
          exitCode: 2,
          message: expect.stringMatching(/Did you mean --job-id\?.*Allowed flags: --job-id/),
        }),
      );
    }

    expect(() => parseCommand(['output', 'jobs', 'get', '--completely-unknown', '1'])).toThrowError(
      expect.objectContaining({
        code: 'UNSUPPORTED_FLAG',
        exitCode: 2,
        message: expect.stringMatching(/Unsupported flag --completely-unknown\..*Allowed flags: --job-id, --category, --field, --limit, --offset/),
      }),
    );
  });

  it('works end-to-end in real CLI subprocess for dry-run alias and UNSUPPORTED_FLAG hint JSON', async () => {
    const aliasDry = await runCli(['output', 'jobs', 'get', '--id', '854', '--dry-run']);
    expect(aliasDry.code).toBe(0);
    expect(JSON.parse(aliasDry.stdout)).toMatchObject({
      ok: true,
      data: { command_id: 'output.jobs.get', params: { job_id: 854 }, dry_run: true },
    });

    const canonicalDry = await runCli(['output', 'jobs', 'get', '--job-id', '854', '--dry-run']);
    expect(canonicalDry.code).toBe(0);
    expect(JSON.parse(canonicalDry.stdout)).toMatchObject({
      ok: true,
      data: { command_id: 'output.jobs.get', params: { job_id: 854 }, dry_run: true },
    });

    const bad = await runCli(['output', 'jobs', 'get', '--jbo-id', '854']);
    expect(bad.code).toBe(2);
    expect(JSON.parse(bad.stdout)).toMatchObject({
      ok: false,
      data: null,
      error: {
        type: 'client_error',
        code: 'UNSUPPORTED_FLAG',
        retryable: false,
        hint: expect.stringContaining('Did you mean --job-id?'),
      },
      meta: { contract_version: '1' },
    });
  });
});

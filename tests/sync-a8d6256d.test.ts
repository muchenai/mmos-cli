import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  commandSpec,
  filterManifest,
  formatCommandHelp,
  manifest,
  parseCommand,
  singlePrimaryKeyAlias,
  validateParams,
  virtualMultipartFileField,
} from '../src/commands.js';
import { CliError } from '../src/runtime/output.js';

const execute = promisify(execFile);
const entry = fileURLToPath(new URL('../dist/main.js', import.meta.url));

describe('MMOS2.0 origin/main (a8d6256d) contract sync & protocol compatibility', () => {
  it('registers all 909 commands and 293 scopes across 8 domains without duplicates or unsupported schemas', () => {
    expect(manifest.commands.length).toBe(909);
    expect(manifest.scopes?.length).toBe(293);
    expect(manifest.domains?.length).toBe(8);
    expect(manifest.scope_presets?.length).toBe(16);

    const expectedCounts: Record<string, number> = {
      annotation: 370,
      approval: 37,
      organization: 32,
      payroll: 185,
      hr: 172,
      integration: 95,
      iam: 15,
      audit: 3,
    };
    for (const [domain, count] of Object.entries(expectedCounts)) {
      expect(filterManifest({ domain, list: true }).items.length, `domain ${domain}`).toBe(count);
    }

    const seenPaths = new Set<string>();
    for (const spec of manifest.commands) {
      const joined = spec.cli_path.join(' ');
      expect(seenPaths.has(joined), `duplicate cli_path: ${joined}`).toBe(false);
      seenPaths.add(joined);
      try {
        validateParams(spec.command_id, {});
      } catch (error) {
        expect(error).toBeInstanceOf(CliError);
        expect((error as CliError).code).not.toBe('UNSUPPORTED_SCHEMA');
      }
    }
  });

  it('keeps newly added restricted read/export scopes out of all:read and domain read presets', () => {
    const newRestricted = [
      'requirement:ocr',
      'hr:contract-batch:read',
      'hr:contract-scenario:read',
      'audit:operations:read',
      'audit:operations:export',
      'payroll:monthly-trial:read',
      'payroll:statutory:read',
      'payroll:subsidies:read',
      'payroll:commissions:read',
      'payroll:social-security:read',
      'payroll:coverage:read',
      'payroll:funding:read',
      'payroll:closing:read',
      'payroll:payslips:read',
      'payroll:settlement:export-read',
      'payroll:tax-filings:read',
      'payroll:tax-filings:download',
      'payroll:arrears:template',
    ];
    for (const preset of manifest.scope_presets ?? []) {
      for (const scope of newRestricted) {
        expect(preset.scopes, `preset ${preset.name} must not include ${scope}`).not.toContain(scope);
      }
    }
  });

  it('parses newly added annotation, approval, organization, audit, payroll, and hr commands', () => {
    const unified = parseCommand([
      'application', 'unified', '--action', 'SAVE', '--project-name', '语音转写', '--idempotency-key', 'u-1',
    ]);
    expect(unified.id).toBe('application.unified');
    expect(unified.params).toEqual({ action: 'SAVE', project_name: '语音转写' });

    const progress = parseCommand(['approval', 'progress', '--kind', 'PROJECT_INITIATION', '--object-id', '42']);
    expect(progress.id).toBe('approval.progress');
    expect(progress.params).toEqual({ kind: 'PROJECT_INITIATION', object_id: 42 });

    const teamHandled = parseCommand([
      'approval', 'list', '--tab', 'TEAM_HANDLED', '--search', '测试', '--date-from', '2026-12-01',
    ]);
    expect(teamHandled.id).toBe('approval.list');
    expect(teamHandled.params).toMatchObject({ tab: 'TEAM_HANDLED', search: '测试', date_from: '2026-12-01' });

    const statPaid = parseCommand(['org', 'calendar', 'statutory-paid', 'get', '--company-id', '1', '--month', '2026-10']);
    expect(statPaid.id).toBe('org.calendar.statutory-paid.get');
    expect(statPaid.params).toEqual({ company_id: 1, month: '2026-10' });

    const auditList = parseCommand(['audit', 'operations', 'list', '--domain', 'payroll', '--date-from', '2026-12-01']);
    expect(auditList.id).toBe('audit.operations.list');
    expect(auditList.params).toEqual({ domain: 'payroll', date_from: '2026-12-01' });

    const auditExport = parseCommand(['audit', 'operations', 'export', '--domain', 'hr', '--delegated-only', 'true']);
    expect(auditExport.id).toBe('audit.operations.export');
    expect(auditExport.params).toEqual({ domain: 'hr', delegated_only: true });

    const payrollStage = parseCommand([
      'payroll', 'statutory', 'stage',
      '--salary-month', '2026-12',
      '--fee-month', '2026-12',
      '--entity-id', '3',
      '--files', 'statutory.xlsx',
      '--idempotency-key', 'ps-1',
    ]);
    expect(payrollStage.id).toBe('payroll.statutory.stage');
    expect(payrollStage.params).toMatchObject({
      salary_month: '2026-12',
      fee_month: '2026-12',
      entity_id: 3,
      files: 'statutory.xlsx',
    });

    const dlWithReq = parseCommand([
      'file', 'download', '--id', '5', '--requirement-id', '18', '--preview', 'true', '--output', 'req.pdf',
    ]);
    expect(dlWithReq.id).toBe('file.download');
    expect(dlWithReq.params).toEqual({ id: 5, requirement_id: 18, preview: true });
  });

  it('auto-aliases --id for new single-PK get commands and exposes virtual --file in help & validation', () => {
    expect(singlePrimaryKeyAlias(commandSpec('hr.contract-templates.get'))).toBe('template_id');
    expect(singlePrimaryKeyAlias(commandSpec('hr.contract-batches.get'))).toBe('batch_id');
    expect(singlePrimaryKeyAlias(commandSpec('org.calendar.statutory-paid.get'))).toBeUndefined();

    expect(parseCommand(['hr', 'contract-templates', 'get', '--id', '15']).params).toEqual({ template_id: 15 });
    expect(parseCommand(['hr', 'contract-batches', 'get', '--id', '22']).params).toEqual({ batch_id: 22 });

    expect(virtualMultipartFileField(commandSpec('hr.contract-templates.create'))).toEqual({
      field: 'file',
      required: true,
    });
    expect(virtualMultipartFileField(commandSpec('hr.contract-templates.versions.upload'))).toEqual({
      field: 'file',
      required: true,
    });
    expect(virtualMultipartFileField(commandSpec('file.upload'))).toBeUndefined();

    const helpText = formatCommandHelp(
      ['hr', 'contract-templates', 'create'],
      ['hr', 'contract-templates', 'create', '--help'],
    );
    expect(helpText).toContain('--file <string (file path)>');
    expect(helpText).toContain('--file');
    expect(helpText).toContain('(required) string (file path)');
  });

  it('runs --dry-run and --help cleanly in subprocess for new contract commands', async () => {
    const dryUpload = await execute(process.execPath, [
      entry, 'file', 'upload',
      '--purpose', 'REQUIREMENT_ATTACHMENT',
      '--file', 'req.pdf',
      '--idempotency-key', 'req-1',
      '--dry-run',
    ]);
    expect(JSON.parse(dryUpload.stdout)).toMatchObject({
      ok: true,
      data: {
        command_id: 'file.upload',
        params: { purpose: 'REQUIREMENT_ATTACHMENT', file: 'req.pdf' },
        idempotency_key: 'req-1',
        dry_run: true,
      },
    });

    const dryTpl = await execute(process.execPath, [
      entry, 'hr', 'contract-templates', 'create',
      '--code', 'TPL-1',
      '--name', '合同模板',
      '--contract-type', 'LABOR',
      '--file', 'tpl.docx',
      '--idempotency-key', 'tpl-k1',
      '--dry-run',
    ]);
    expect(JSON.parse(dryTpl.stdout)).toMatchObject({
      ok: true,
      data: {
        command_id: 'hr.contract-templates.create',
        params: { code: 'TPL-1', name: '合同模板', contract_type: 'LABOR', file: 'tpl.docx' },
        idempotency_key: 'tpl-k1',
        dry_run: true,
      },
    });

    const dryDl = await execute(process.execPath, [
      entry, 'file', 'download',
      '--id', '5',
      '--requirement-id', '18',
      '--preview', 'true',
      '--dry-run',
    ]);
    expect(JSON.parse(dryDl.stdout)).toMatchObject({
      ok: true,
      data: {
        command_id: 'file.download',
        params: { id: 5, requirement_id: 18, preview: true },
        dry_run: true,
      },
    });
  });
});

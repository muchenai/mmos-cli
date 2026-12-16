import { randomUUID } from 'node:crypto';

export interface CliErrorDetail {
  type: string;
  code: string;
  retryable: boolean;
  hint: string;
  http_status?: number;
  response_summary?: string;
}

export interface Envelope<T = unknown> {
  ok: boolean;
  data?: T;
  command?: string;
  error?: CliErrorDetail;
  meta: { request_id: string; contract_version: string };
}

export class CliError extends Error {
  constructor(public code: string, public exitCode = 2, hint = code, public envelope?: Envelope) { super(hint); }
}

export function result<T>(data: T): Envelope<T> {
  return { ok: true, data, meta: { request_id: randomUUID(), contract_version: '1' } };
}

export function failure(error: unknown): { envelope: Envelope; exitCode: number } {
  const known = error instanceof CliError ? error : new CliError('LOCAL_FAILURE', 6, 'Local operation failed');
  return {
    exitCode: known.exitCode,
    envelope: known.envelope ?? { ok: false, data: null, error: { type: 'client_error', code: known.code, retryable: false, hint: known.message }, meta: result(null).meta },
  };
}

const MAX_TABLE_CELL_WIDTH = 80;

function isWideCodePoint(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    code === 0x2329 || code === 0x232a ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3040 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

export function displayWidth(value: string): number {
  let width = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

function truncateDisplay(value: string, maxWidth: number): string {
  if (displayWidth(value) <= maxWidth) return value;
  const target = Math.max(1, maxWidth - 3);
  let out = '';
  let width = 0;
  for (const ch of value) {
    const w = isWideCodePoint(ch.codePointAt(0)!) ? 2 : 1;
    if (width + w > target) break;
    out += ch;
    width += w;
  }
  return `${out}...`;
}

function padDisplay(value: string, width: number): string {
  const pad = Math.max(0, width - displayWidth(value));
  return pad > 0 ? value + ' '.repeat(pad) : value;
}

function formatTableCell(value: unknown): string {
  if (value === undefined) return '';
  if (value === null) return 'null';
  const raw = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  const singleLine = raw.replace(/[\r\n\t]+/g, ' ');
  return truncateDisplay(singleLine, MAX_TABLE_CELL_WIDTH);
}

export function render(envelope: Envelope, format = 'json'): string {
  if (format === 'json' || !envelope.ok) return JSON.stringify(envelope);
  const data = envelope.data;
  const rows = Array.isArray(data) ? data : (data && typeof data === 'object' && 'items' in data ? (data as { items: unknown[] }).items : [data]);
  const objects: Record<string, unknown>[] = rows.map(row => row !== null && typeof row === 'object' ? row as Record<string, unknown> : { value: row });
  const keys = [...new Set(objects.flatMap(row => Object.keys(row)))];
  const display = objects.map(row => keys.map(key => formatTableCell(row[key])));
  const widths = keys.map((key, index) => Math.max(displayWidth(key), ...display.map(row => displayWidth(row[index]))));
  return [keys, keys.map((_, index) => '-'.repeat(widths[index])), ...display]
    .map(row => row.map((cell, index) => padDisplay(cell, widths[index])).join(' | ').trimEnd()).join('\n');
}

import { randomUUID } from 'node:crypto';
export class CliError extends Error {
    code;
    exitCode;
    envelope;
    constructor(code, exitCode = 2, hint = code, envelope) {
        super(hint);
        this.code = code;
        this.exitCode = exitCode;
        this.envelope = envelope;
    }
}
export function result(data) {
    return { ok: true, data, meta: { request_id: randomUUID(), contract_version: '1' } };
}
export function failure(error) {
    const known = error instanceof CliError ? error : new CliError('LOCAL_FAILURE', 6, 'Local operation failed');
    return {
        exitCode: known.exitCode,
        envelope: known.envelope ?? { ok: false, data: null, error: { type: 'client_error', code: known.code, retryable: false, hint: known.message }, meta: result(null).meta },
    };
}
export function render(envelope, format = 'json') {
    if (format === 'json' || !envelope.ok)
        return JSON.stringify(envelope);
    const data = envelope.data;
    const rows = Array.isArray(data) ? data : (data && typeof data === 'object' && 'items' in data ? data.items : [data]);
    const objects = rows.map(row => row !== null && typeof row === 'object' ? row : { value: row });
    const keys = [...new Set(objects.flatMap(row => Object.keys(row)))];
    const cells = objects.map(row => keys.map(key => JSON.stringify(row[key]) ?? ''));
    const display = cells.map(row => row.map(value => value.startsWith('"') ? value.slice(1, -1) : value));
    const widths = keys.map((key, index) => Math.max(key.length, ...display.map(row => row[index].length)));
    return [keys, keys.map((_, index) => '-'.repeat(widths[index])), ...display]
        .map(row => row.map((cell, index) => cell.padEnd(widths[index])).join(' | ').trimEnd()).join('\n');
}

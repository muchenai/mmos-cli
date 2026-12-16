import { expect, it, vi } from 'vitest';
import { HttpClient, summarizeResponseBody } from '../src/runtime/http.js';
import { result } from '../src/runtime/output.js';

const path = '/api/v1/assistant/commands/requirement.create/invoke';
const body = { params: {}, operation_revision: '1', idempotency_key: 'original-key' };

it.each([
  ['proxy 502', () => new Response('<html>bad gateway</html>', { status: 502 })],
  ['proxy 504', () => new Response('<html>timeout</html>', { status: 504 })],
  ['truncated JSON', () => new Response('{"ok":true,"data":')],
  ['empty text', () => new Response('')],
  ['empty', () => new Response(null, { status: 504 })],
  ['invalid envelope', () => Response.json({ message: 'timeout' })],
  ['oversized', () => new Response('x'.repeat(10_000_001))],
  ['broken stream', () => new Response(new ReadableStream({ start(controller) { controller.error(new Error('connection lost')); } }))],
  ['server envelope', () => Response.json({ ...result(null), ok: false, error: { type: 'server', code: 'SERVER_FAILURE', retryable: false, hint: 'failed after commit' } }, { status: 500 })],
] as const)('write %s reports unknown outcome with original recovery identity', async (_, response) => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response());
  try {
    await expect(new HttpClient('http://localhost').request(path, body)).rejects.toMatchObject({
      code: 'EXECUTION_OUTCOME_UNKNOWN', exitCode: 6,
      message: expect.stringContaining('operation result --command-id requirement.create --idempotency-key original-key'),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { fetcher.mockRestore(); }
});

it('reports write timeout without retrying', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
  try {
    await expect(new HttpClient('http://localhost').request(path, body)).rejects.toMatchObject({ code: 'EXECUTION_OUTCOME_UNKNOWN', exitCode: 6 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally { fetcher.mockRestore(); }
});

it('fails local serialization before sending a write', async () => {
  const circular: Record<string, unknown> = { ...body };
  circular.self = circular;
  const fetcher = vi.spyOn(globalThis, 'fetch');
  try {
    await expect(new HttpClient('http://localhost').request(path, circular)).rejects.toBeInstanceOf(TypeError);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { fetcher.mockRestore(); }
});

it.each([
  [401, 'AUTHENTICATION_REQUIRED', 3], [403, 'SCOPE_DENIED', 4],
  [409, 'VERSION_CONFLICT', 5], [422, 'INVALID_PARAMS', 2], [429, 'RATE_LIMITED', 6],
] as const)('preserves trusted business rejection %s', async (status, code, exitCode) => {
  const hint = status === 422 ? '客户层仅维护统一名称和签单策略，停用请在公司主体中办理' : 'business rejection';
  const envelope = { ...result(null), ok: false, error: { type: 'request_error', code, retryable: false, hint } };
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(envelope, { status }));
  try {
    await expect(new HttpClient('http://localhost').request(path, body)).rejects.toMatchObject({ code, exitCode, message: hint, envelope });
  } finally { fetcher.mockRestore(); }
});

it.each([
  ['/api/v1/iam/cli/tokens/refresh', { refresh_token: 'test' }],
  ['/api/v1/assistant/commands/project.get/invoke', { params: { id: 1 } }],
  ['/api/v1/assistant/executions/lookup', { command_id: 'requirement.create', idempotency_key: 'original-key' }],
] as const)('preserves protocol failure outside write invoke %s', async (requestPath, requestBody) => {
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>timeout</html>', { status: 504 }));
  try {
    await expect(new HttpClient('http://localhost').request(requestPath, requestBody)).rejects.toMatchObject({ code: 'PROTOCOL_MISMATCH', exitCode: 6 });
  } finally { fetcher.mockRestore(); }
});

it('rejects foreign origin before sending a write', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch');
  try {
    await expect(new HttpClient('http://localhost').request('http://other.test' + path, body)).rejects.toMatchObject({ code: 'ORIGIN_MISMATCH' });
    expect(fetcher).not.toHaveBeenCalled();
  } finally { fetcher.mockRestore(); }
});

it('distinguishes 403 non-JSON CSRF gateway block from 503 CLI disabled with http_status and sanitized summary', async () => {
  const csrfHtml = `<!DOCTYPE html><html><head><title>403 Forbidden</title><style>body{color:red}</style></head>
    <body><h1>Forbidden (403)</h1><p>CSRF verification failed. Request aborted.</p>
    <p>Cookie: sessionid=supersecret123; csrftoken=tok999</p>
    <p>Authorization: Bearer my-secret-token-value</p>
    <script>alert('hidden')</script>${'padding '.repeat(100)}</body></html>`;
  const disabledJson = {
    ...result(null),
    ok: false,
    error: { type: 'availability', code: 'CLI_UNAVAILABLE', retryable: false, hint: 'Request rejected' },
  };
  const csrfContractJson = {
    ...result(null),
    ok: false,
    error: { type: 'availability', code: 'CLI_UNAVAILABLE', retryable: false, hint: 'Request rejected' },
  };
  const fetcher = vi.spyOn(globalThis, 'fetch');
  try {
    fetcher.mockResolvedValueOnce(new Response(csrfHtml, { status: 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
    const err403 = await new HttpClient('http://localhost').request('/api/v1/iam/cli/device-requests', { scopes: ['all:read'] }).catch(e => e);
    expect(err403).toMatchObject({ code: 'CSRF_REJECTED', exitCode: 6 });
    expect(err403.envelope).toMatchObject({
      ok: false,
      data: null,
      error: {
        type: 'gateway_error',
        code: 'CSRF_REJECTED',
        http_status: 403,
        retryable: false,
      },
      meta: { contract_version: '1' },
    });
    expect(err403.envelope.error.hint).toContain('403');
    expect(err403.envelope.error.hint).toContain('CSRF');
    expect(err403.envelope.error.hint).toContain('--scopes');
    const summary403: string = err403.envelope.error.response_summary;
    expect(summary403).toContain('CSRF verification failed');
    expect(summary403.length).toBeLessThanOrEqual(200);
    expect(summary403).not.toContain('<html>');
    expect(summary403).not.toContain('<style>');
    expect(summary403).not.toContain('supersecret123');
    expect(summary403).not.toContain('tok999');
    expect(summary403).not.toContain('my-secret-token-value');

    fetcher.mockResolvedValueOnce(Response.json(disabledJson, { status: 503 }));
    const err503 = await new HttpClient('http://localhost').request('/api/v1/iam/cli/device-requests', { scopes: ['all:read'] }).catch(e => e);
    expect(err503).toMatchObject({ code: 'CLI_UNAVAILABLE', exitCode: 6 });
    expect(err503.envelope.error).toMatchObject({
      code: 'CLI_UNAVAILABLE',
      http_status: 503,
      response_summary: 'CLI_UNAVAILABLE: Request rejected',
    });
    expect(err503.envelope.error.hint).toContain('503');
    expect(err503.envelope.error.hint).toContain('CLI 开关未开启');
    expect(err503.envelope.error.hint).not.toBe(err403.envelope.error.hint);

    fetcher.mockResolvedValueOnce(Response.json(csrfContractJson, { status: 403 }));
    const err403Json = await new HttpClient('http://localhost').request('/api/v1/iam/cli/device-requests', { scopes: ['all:read'] }).catch(e => e);
    expect(err403Json).toMatchObject({ code: 'CLI_UNAVAILABLE', exitCode: 4 });
    expect(err403Json.envelope.error).toMatchObject({
      code: 'CLI_UNAVAILABLE',
      http_status: 403,
      response_summary: 'CLI_UNAVAILABLE: Request rejected',
    });
    expect(err403Json.envelope.error.hint).toContain('403');
    expect(err403Json.envelope.error.hint).toContain('CSRF');
    expect(err403Json.envelope.error.hint).not.toBe(err503.envelope.error.hint);

    fetcher.mockResolvedValueOnce(new Response('<html><title>503 Service Unavailable</title><body><p>CLI feature disabled</p></body></html>', { status: 503, headers: { 'Content-Type': 'text/html' } }));
    const err503Html = await new HttpClient('http://localhost').request('/api/v1/iam/cli/session').catch(e => e);
    expect(err503Html).toMatchObject({ code: 'CLI_UNAVAILABLE', exitCode: 6 });
    expect(err503Html.envelope.error).toMatchObject({ http_status: 503 });
    expect(err503Html.envelope.error.response_summary).toContain('CLI feature disabled');
    expect(err503Html.envelope.error.response_summary).not.toContain('<html>');
  } finally { fetcher.mockRestore(); }
});

it('redacts secrets, cookies, headers, JWTs and truncates oversized response summaries', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturevaluehere';
  const raw = `Set-Cookie: sessionid=abc123; HttpOnly\nAuthorization: Bearer top-secret-bearer\nCSRF token missing with jwt=${jwt} csrfmiddlewaretoken=hidden_csrf_val ` + 'x'.repeat(400);
  const summary = summarizeResponseBody(raw, 'text/plain')!;
  expect(summary).toBeDefined();
  expect(summary.length).toBeLessThanOrEqual(200);
  expect(summary.endsWith('...')).toBe(true);
  expect(summary).not.toContain('abc123');
  expect(summary).not.toContain('top-secret-bearer');
  expect(summary).not.toContain('signaturevaluehere');
  expect(summary).not.toContain('hidden_csrf_val');
  expect(summary).toContain('CSRF token missing');

  const jsonSummary = summarizeResponseBody(JSON.stringify({ detail: 'CSRF Failed: CSRF token missing.', cookie: 'secret=1' }), 'application/json');
  expect(jsonSummary).toBe('CSRF Failed: CSRF token missing.');
});

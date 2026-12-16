import { CliError, result, type CliErrorDetail, type Envelope } from './output.js';
import { normalizeOrigin } from './profile.js';
import {
  extractVersionInfoFromHeaders,
  mergeServerVersionInfo,
  type ServerCliVersionInfo,
} from './version.js';

export interface RequestOptions { executionContext?: { commandId: string; idempotencyKey: string } }
export interface ClientInfo { version?: string; distribution?: 'market' | 'standalone' }

const MAX_RESPONSE_SUMMARY_LENGTH = 200;
const MAX_SUMMARY_SCAN_LENGTH = 16_384;
const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const MIN_HTTP_TIMEOUT_MS = 1_000;
const MAX_HTTP_TIMEOUT_MS = 300_000;
const GENERIC_UNAVAILABLE_HINT = /^(?:request rejected|cli unavailable|forbidden|service unavailable|unavailable)\.?$/i;
const SENSITIVE_JSON_KEY = /(?:cookie|authorization|token|secret|password|passwd|session|api[_-]?key|credential)/i;

export function resolveHttpTimeoutMs(explicit?: number): number {
  if (explicit !== undefined) return explicit;
  const raw = process.env.MMOS_CLI_TIMEOUT_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_HTTP_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < MIN_HTTP_TIMEOUT_MS || parsed > MAX_HTTP_TIMEOUT_MS) {
    return DEFAULT_HTTP_TIMEOUT_MS;
  }
  return parsed;
}

export function hasProxyEnv(): { http_proxy: boolean; https_proxy: boolean; no_proxy: boolean } {
  return {
    http_proxy: Boolean(process.env.HTTP_PROXY || process.env.http_proxy),
    https_proxy: Boolean(process.env.HTTPS_PROXY || process.env.https_proxy),
    no_proxy: Boolean(process.env.NO_PROXY || process.env.no_proxy),
  };
}

export function classifyTransportError(error: unknown, timeoutMs: number): CliError {
  const err = error as (Error & { code?: string; cause?: { code?: string; name?: string } }) | undefined;
  const name = err?.name ?? '';
  const code = err?.cause?.code ?? err?.code ?? '';
  const proxy = hasProxyEnv();
  const proxyNote = (proxy.http_proxy || proxy.https_proxy)
    ? '（检测到已设置 HTTP(S)_PROXY 环境变量；Node 22 原生 fetch 默认不自动走该代理）'
    : '';

  if (name === 'TimeoutError' || name === 'AbortError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') {
    return new CliError(
      'TRANSPORT_ERROR',
      6,
      `HTTP 请求超时（>${timeoutMs}ms）。请检查网络连通性或适当设置环境变量 MMOS_CLI_TIMEOUT_MS${proxyNote}，也可运行 mmos-cli doctor 排查。`,
    );
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new CliError(
      'TRANSPORT_ERROR',
      6,
      `DNS 域名解析失败（${code}）。请检查网络、DNS 配置及 profile origin 域名是否正确${proxyNote}。`,
    );
  }
  if (code === 'ECONNREFUSED') {
    return new CliError(
      'TRANSPORT_ERROR',
      6,
      `目标服务拒绝连接（ECONNREFUSED）。请确认目标 MMOS 服务已启动且端口与 origin 地址正确${proxyNote}。`,
    );
  }
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'UND_ERR_SOCKET') {
    return new CliError(
      'TRANSPORT_ERROR',
      6,
      `与服务端的连接被重置或提前中断（${code}）。请检查网络或反向代理稳定性后重试${proxyNote}。`,
    );
  }
  if (
    /^(?:CERT_|ERR_TLS_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT)/.test(code)
  ) {
    return new CliError(
      'TRANSPORT_ERROR',
      6,
      `TLS/HTTPS 证书校验失败（${code}）。请检查目标站证书链或企业代理根证书配置。`,
    );
  }
  return new CliError(
    'TRANSPORT_ERROR',
    6,
    `Request failed or response was lost${code ? ` (${code})` : ''}${proxyNote}`,
  );
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    out += (code < 0x20 || code === 0x7f) ? ' ' : value[i];
  }
  return out;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replaceAll('&nbsp;', ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', '\'')
    .replaceAll('&#x27;', '\'');
}

export function sanitizeResponseText(value: string, maxLength = MAX_RESPONSE_SUMMARY_LENGTH): string | undefined {
  if (!value) return undefined;
  let text = value.slice(0, MAX_SUMMARY_SCAN_LENGTH);
  text = text.replace(/^\s*(?:set-)?cookie\s*:.*$/gim, 'Cookie=[REDACTED]');
  text = text.replace(/^\s*authorization\s*:.*$/gim, 'Authorization=[REDACTED]');
  text = text.replace(/^\s*x-csrftoken\s*:.*$/gim, 'X-CSRFToken=[REDACTED]');
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_JWT]');
  text = text.replace(
    /\b((?:set-)?cookie|authorization|x-csrftoken|csrfmiddlewaretoken|csrftoken|sessionid|access_token|refresh_token|device_secret|api[_-]?key|password|passwd|secret)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s;,}&]+)/gi,
    '$1=[REDACTED]',
  );
  text = stripControlChars(text).replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
}

function extractHtmlSummary(rawHtml: string): string | undefined {
  const cleaned = rawHtml
    .slice(0, MAX_SUMMARY_SCAN_LENGTH)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (fragment: string) => {
    const plain = decodeHtmlEntities(fragment.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const key = plain.toLowerCase();
    if (!plain || seen.has(key)) return;
    seen.add(key);
    parts.push(plain);
  };
  for (const match of cleaned.matchAll(/<(title|h1|h2|p)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    add(match[2] ?? '');
    if (parts.join(' | ').length >= MAX_RESPONSE_SUMMARY_LENGTH) break;
  }
  if (parts.length > 0) return sanitizeResponseText(parts.join(' | '));
  return sanitizeResponseText(decodeHtmlEntities(cleaned.replace(/<[^>]+>/g, '\n')));
}

function extractJsonSummary(parsed: unknown): string | undefined {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const parts: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) parts.push(value.trim());
  };
  if (typeof record.error === 'string') push(record.error);
  else if (record.error && typeof record.error === 'object' && !Array.isArray(record.error)) {
    const nested = record.error as Record<string, unknown>;
    push(nested.code);
    push(nested.hint);
    push(nested.message);
    push(nested.detail);
  }
  for (const key of ['detail', 'message', 'reason', 'title', 'code', 'hint']) push(record[key]);
  if (parts.length > 0) return sanitizeResponseText([...new Set(parts)].join(': '));
  const safePrimitives: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (SENSITIVE_JSON_KEY.test(key)) continue;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      safePrimitives.push(`${key}=${String(value)}`);
    }
    if (safePrimitives.length >= 6) break;
  }
  return safePrimitives.length ? sanitizeResponseText(safePrimitives.join(', ')) : undefined;
}

export function summarizeResponseBody(rawText: string, contentType?: string | null): string | undefined {
  const sample = rawText.slice(0, MAX_SUMMARY_SCAN_LENGTH);
  const trimmed = sample.trim();
  if (!trimmed) return undefined;
  const lowerType = (contentType ?? '').toLowerCase();
  if (lowerType.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(rawText) as unknown;
      const extracted = extractJsonSummary(parsed);
      if (extracted) return extracted;
    } catch {
      // Fall through to HTML/plain-text summarization for truncated or malformed JSON.
    }
  }
  if (lowerType.includes('html') || /<(?:!doctype|html|head|body|title|h[1-6]|p|div|span|script|style)\b/i.test(sample)) {
    return extractHtmlSummary(sample);
  }
  return sanitizeResponseText(sample);
}

function isMalformedContractEnvelope(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const record = parsed as Record<string, unknown>;
  return 'meta' in record && (typeof record.ok === 'boolean' || 'error' in record);
}

export function buildNonContractHttpError(status: number, rawText: string, contentType?: string | null, parsed?: unknown): CliError {
  const summary = summarizeResponseBody(rawText, contentType);
  const meta = result(null).meta;
  const malformedContract = isMalformedContractEnvelope(parsed);

  if (!malformedContract && status === 403) {
    const inspect = `${summary ?? ''} ${rawText.slice(0, 4096)}`;
    const isCsrf = /\bcsrf\b|cross[- ]site/i.test(inspect);
    const code = isCsrf ? 'CSRF_REJECTED' : 'GATEWAY_REJECTED';
    const hint = isCsrf
      ? 'HTTP 403：请求被服务端 CSRF 校验或网关安全策略拦截（返回非 JSON/非协议响应），并非参数或 --scopes 权限问题，请勿反复更换 --scopes 重试；请检查服务端 CSRF/网关配置或运行 mmos-cli doctor 排查。'
      : 'HTTP 403：请求被网关或前置代理拦截（返回非 JSON/非协议响应），并非业务权限或 --scopes 不足，请勿反复更换 --scopes 重试；请检查服务地址与网关配置或运行 mmos-cli doctor 排查。';
    const detail: CliErrorDetail = {
      type: 'gateway_error',
      code,
      retryable: false,
      hint,
      http_status: 403,
      ...(summary ? { response_summary: summary } : {}),
    };
    return new CliError(code, 6, hint, { ok: false, data: null, error: detail, meta });
  }

  if (!malformedContract && status === 503) {
    const inspect = `${summary ?? ''} ${rawText.slice(0, 4096)}`;
    const cliDisabled = /cli[_ -]?(?:disabled|unavailable|off|not[_ -]?enabled)|开关未开|未开启|feature[_ -]?disabled/i.test(inspect);
    const code = cliDisabled ? 'CLI_UNAVAILABLE' : 'SERVICE_UNAVAILABLE';
    const hint = cliDisabled
      ? 'HTTP 503：服务端 CLI 功能开关未开启或已停用，请勿反复更换 --scopes 重试；请联系管理员确认目标环境的 CLI 开关配置，或运行 mmos-cli doctor 检查。'
      : 'HTTP 503：服务端 CLI 开关未开启或服务暂不可用（返回非 JSON/非协议响应），请勿反复更换 --scopes 重试；请运行 mmos-cli doctor 检查服务连通性与 CLI 开关状态，或联系管理员排查。';
    const detail: CliErrorDetail = {
      type: 'service_unavailable',
      code,
      retryable: !cliDisabled,
      hint,
      http_status: 503,
      ...(summary ? { response_summary: summary } : {}),
    };
    return new CliError(code, 6, hint, { ok: false, data: null, error: detail, meta });
  }

  let hint: string;
  if (status === 404) {
    hint = 'HTTP 404：目标服务端未找到该 CLI 接口（返回非协议响应），请检查 profile origin 地址及服务端版本。';
  } else if (status === 502 || status === 504) {
    hint = `HTTP ${status}：上游网关或服务端超时/返回非协议响应，请稍后重试或运行 mmos-cli doctor 检查服务连通性。`;
  } else if (status > 0) {
    hint = `HTTP ${status}：服务端返回非 JSON 或不符合 MMOS CLI 协议的响应。`;
  } else {
    hint = '服务端返回非 JSON 或不符合 MMOS CLI 协议的响应。';
  }
  const detail: CliErrorDetail = {
    type: 'protocol_error',
    code: 'PROTOCOL_MISMATCH',
    retryable: status === 502 || status === 504,
    hint,
    ...(status > 0 ? { http_status: status } : {}),
    ...(summary ? { response_summary: summary } : {}),
  };
  return new CliError('PROTOCOL_MISMATCH', 6, hint, { ok: false, data: null, error: detail, meta });
}

export function enrichContractError(error: CliErrorDetail, status: number): void {
  error.http_status = status;
  if (error.code === 'CLI_UNAVAILABLE') {
    const originalHint = typeof error.hint === 'string' ? error.hint.trim() : '';
    const summary = sanitizeResponseText(originalHint ? `${error.code}: ${originalHint}` : error.code);
    if (summary && !error.response_summary) error.response_summary = summary;
    if (!originalHint || GENERIC_UNAVAILABLE_HINT.test(originalHint)) {
      if (status === 403) {
        error.hint = 'HTTP 403：请求被网关或服务端 CSRF/安全策略拦截，并非 --scopes 授权范围不足，请勿反复更换 --scopes 重试；请检查目标 origin、反向代理/CSRF 配置或运行 mmos-cli doctor 排查。';
      } else if (status === 503) {
        error.hint = 'HTTP 503：服务端 CLI 开关未开启或服务暂不可用，请勿反复更换 --scopes 重试；请运行 mmos-cli doctor 检查环境连通性与 CLI 开关状态，或联系管理员确认目标环境已开启 CLI。';
      } else {
        error.hint = `HTTP ${status}：CLI 服务当前不可用，请勿盲目更换 --scopes 重试；请运行 mmos-cli doctor 检查环境状态。`;
      }
    }
  }
}

export class HttpClient {
  public origin: string;
  public lastServerVersionInfo?: ServerCliVersionInfo;
  private timeout: number;
  private clientInfo?: ClientInfo;
  constructor(origin: string, timeout?: number, clientInfo?: ClientInfo) {
    this.origin = normalizeOrigin(origin);
    this.timeout = resolveHttpTimeoutMs(timeout);
    this.clientInfo = clientInfo;
  }
  async request<T>(path: string, body?: unknown, token?: string, options?: RequestOptions): Promise<Envelope<T>> {
    const url = new URL(path, this.origin);
    if (url.origin !== this.origin || !path.startsWith('/')) throw new CliError('ORIGIN_MISMATCH', 6);
    this.lastServerVersionInfo = undefined;
    const serializedBody = body === undefined ? undefined : JSON.stringify(body);
    const command = /^\/api\/v1\/assistant\/commands\/([^/]+)\/invoke$/.exec(path)?.[1];
    const key = body && typeof body === 'object' && 'idempotency_key' in body ? body.idempotency_key : undefined;
    const execution = options?.executionContext;
    const write = execution || command && typeof key === 'string' && key.length > 0;
    const recoveryHint = `Query operation result --command-id ${execution?.commandId ?? command} --idempotency-key ${execution?.idempotencyKey ?? key}. NOT_OBSERVED does not prove no execution. Explicitly resend only the original plan/request and key. Never automatically retry or replace the key`;
    let trustedRejection = false;
    try {
      const response = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
        signal: AbortSignal.timeout(this.timeout),
        headers: {
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(this.clientInfo?.version ? { 'X-MMOS-CLI-Version': this.clientInfo.version } : {}),
          ...(this.clientInfo?.distribution ? { 'X-MMOS-CLI-Distribution': this.clientInfo.distribution } : {}),
        },
        body: serializedBody,
      });
      if (response.status >= 300 && response.status < 400) throw new CliError('REDIRECT_REJECTED', 6);
      const headerVersionInfo = extractVersionInfoFromHeaders(response.headers);
      if (headerVersionInfo) this.lastServerVersionInfo = headerVersionInfo;
      const contentType = response.headers.get('content-type');
      if (!response.body) throw buildNonContractHttpError(response.status, '', contentType);
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body.getReader();
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 10_000_000) {
            await reader.cancel();
            throw new CliError('RESPONSE_TOO_LARGE', 6);
          }
          chunks.push(part.value);
        }
      } finally { reader.releaseLock(); }
      const rawText = Buffer.concat(chunks).toString('utf8');
      let envelope: Envelope<T>;
      try { envelope = JSON.parse(rawText) as Envelope<T>; }
      catch { throw buildNonContractHttpError(response.status, rawText, contentType); }
      if (envelope && typeof envelope === 'object') {
        this.lastServerVersionInfo = mergeServerVersionInfo(headerVersionInfo, envelope);
      }
      if (!envelope || typeof envelope !== 'object' || typeof envelope.ok !== 'boolean' || typeof envelope.meta?.request_id !== 'string' || envelope.meta.contract_version !== '1') {
        throw buildNonContractHttpError(response.status, rawText, contentType, envelope);
      }
      if (!response.ok || !envelope.ok) {
        if (!envelope.error || !/^[A-Z][A-Z0-9_]*$/.test(envelope.error.code)) {
          throw buildNonContractHttpError(response.status, rawText, contentType, envelope);
        }
        enrichContractError(envelope.error, response.status);
        trustedRejection = response.status >= 400 && response.status < 500 && envelope.ok === false &&
          typeof envelope.error.type === 'string' && typeof envelope.error.retryable === 'boolean' && typeof envelope.error.hint === 'string';
        const exitCode = envelope.error.code === 'CONFIRMATION_REQUIRED' ? 10 : envelope.error.code === 'EXECUTION_OUTCOME_UNKNOWN' ? 6 : response.status >= 500 ? 6 : (({ 401: 3, 403: 4, 409: 5, 429: 6 } as Record<number, number>)[response.status] ?? 2);
        if (write && trustedRejection && envelope.error.code === 'EXECUTION_OUTCOME_UNKNOWN') envelope.error.hint += ` ${recoveryHint}`;
        throw new CliError(envelope.error.code, exitCode, envelope.error.hint, envelope);
      }
      if (execution && (envelope.command !== execution.commandId || !envelope.data || typeof envelope.data !== 'object')) throw new CliError('PROTOCOL_MISMATCH', 6);
      return envelope;
    } catch (error) {
      if (write && !trustedRejection) {
        const prev = error instanceof CliError ? error.envelope?.error : undefined;
        const extra = prev ? {
          ...(prev.http_status !== undefined ? { http_status: prev.http_status } : {}),
          ...(prev.response_summary ? { response_summary: prev.response_summary } : {}),
        } : {};
        const unknownEnvelope = Object.keys(extra).length
          ? { ok: false, data: null, error: { type: 'client_error', code: 'EXECUTION_OUTCOME_UNKNOWN', retryable: false, hint: recoveryHint, ...extra }, meta: result(null).meta }
          : undefined;
        throw new CliError('EXECUTION_OUTCOME_UNKNOWN', 6, recoveryHint, unknownEnvelope);
      }
      if (error instanceof CliError) throw error;
      throw classifyTransportError(error, this.timeout);
    }
  }
}

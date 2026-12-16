import { CredentialStore, type Credentials } from '../auth/credentials.js';
import { Session } from '../auth/session.js';
import { MarketCatalog, type CatalogIndex } from './catalog.js';
import { hasProxyEnv, HttpClient } from './http.js';
import { CliError, result, type Envelope } from './output.js';
import type { ProfileStore } from './profile.js';
import { evaluateCliUpdate, type CliUpdateState } from './version.js';

const SESSION_ENDPOINT = '/api/v1/iam/cli/session';

export interface DoctorAuthState {
  authenticated: boolean;
  status:
    | 'authenticated'
    | 'unauthenticated'
    | 'pending_authorization'
    | 'expired_or_revoked'
    | 'repair_required'
    | 'unconfigured'
    | 'unknown';
  code?: string;
  hint?: string;
}

export interface DoctorConnectivityState {
  reachable: boolean | null;
  cli_status: 'enabled' | 'disabled' | 'blocked' | 'not_found' | 'unreachable' | 'skipped' | 'unknown';
  cli_enabled: boolean | null;
  endpoint: string;
  http_status?: number;
  request_id?: string;
  error_code?: string;
  hint?: string;
  response_summary?: string;
}

export interface DoctorSchemaCacheState {
  mode: 'market' | 'bundled';
  ready: boolean;
  error_code?: string;
}

export type DoctorSecureStoreStatus = 'available' | 'unavailable' | 'unsupported' | 'error' | 'skipped';

export interface DoctorReport {
  profile: string | null;
  origin: string | null;
  cli_version: string;
  distribution: 'market' | 'standalone';
  node: string;
  platform: NodeJS.Platform;
  config_dir: string;
  secure_store: string | null;
  secure_store_status: DoctorSecureStoreStatus;
  secure_store_hint?: string;
  proxy_env: { http_proxy: boolean; https_proxy: boolean; no_proxy: boolean };
  auth: DoctorAuthState;
  connectivity: DoctorConnectivityState;
  schema_cache: DoctorSchemaCacheState;
  update: CliUpdateState;
  session: unknown;
}

export interface DoctorOptions {
  profiles: ProfileStore;
  requestedProfile?: string;
  selectedProfile?: { name: string; origin: string };
  cliVersion: string;
  catalog?: CatalogIndex;
  createHttp?: (origin: string) => HttpClient;
  createStore?: (directory: string, profile: string, origin: string) => CredentialStore;
}

function connectivityFromError(error: unknown): DoctorConnectivityState {
  if (!(error instanceof CliError)) {
    return {
      reachable: false,
      cli_status: 'unreachable',
      cli_enabled: null,
      endpoint: SESSION_ENDPOINT,
      error_code: 'LOCAL_FAILURE',
      hint: '服务端连通性探测失败。',
    };
  }
  const detail = error.envelope?.error;
  const httpStatus = detail?.http_status;
  const responseSummary = detail?.response_summary;
  const requestId = error.envelope?.meta?.request_id;
  const base = {
    endpoint: SESSION_ENDPOINT,
    ...(httpStatus !== undefined ? { http_status: httpStatus } : {}),
    ...(requestId ? { request_id: requestId } : {}),
    ...(responseSummary ? { response_summary: responseSummary } : {}),
  };

  if (error.code === 'AUTHENTICATION_REQUIRED') {
    return {
      ...base,
      reachable: true,
      cli_status: 'enabled',
      cli_enabled: true,
      http_status: httpStatus ?? 401,
      hint: '服务端可达且 CLI 开关已开启（匿名探测收到预期的 401 鉴权要求）。',
    };
  }
  if (httpStatus === 503 || error.code === 'CLI_UNAVAILABLE' || error.code === 'SERVICE_UNAVAILABLE') {
    if (httpStatus === 403) {
      return {
        ...base,
        reachable: true,
        cli_status: 'blocked',
        cli_enabled: null,
        error_code: error.code,
        hint: error.message,
      };
    }
    return {
      ...base,
      reachable: true,
      cli_status: 'disabled',
      cli_enabled: false,
      error_code: error.code,
      hint: error.message,
    };
  }
  if (error.code === 'CSRF_REJECTED' || error.code === 'GATEWAY_REJECTED' || httpStatus === 403) {
    return {
      ...base,
      reachable: true,
      cli_status: 'blocked',
      cli_enabled: null,
      error_code: error.code,
      hint: error.message,
    };
  }
  if (httpStatus === 401) {
    return {
      ...base,
      reachable: true,
      cli_status: 'blocked',
      cli_enabled: null,
      error_code: error.code,
      hint: error.message,
    };
  }
  if (httpStatus === 404) {
    return {
      ...base,
      reachable: true,
      cli_status: 'not_found',
      cli_enabled: false,
      error_code: error.code,
      hint: error.message,
    };
  }
  if (error.code === 'REDIRECT_REJECTED') {
    return {
      ...base,
      reachable: true,
      cli_status: 'blocked',
      cli_enabled: null,
      error_code: 'REDIRECT_REJECTED',
      hint: '服务端返回重定向响应，请检查 profile origin 是否为最终 HTTPS 域名。',
    };
  }
  if (error.code === 'TRANSPORT_ERROR') {
    return {
      ...base,
      reachable: false,
      cli_status: 'unreachable',
      cli_enabled: null,
      error_code: 'TRANSPORT_ERROR',
      hint: error.message && error.message !== 'TRANSPORT_ERROR'
        ? error.message
        : '无法连接到目标 MMOS 服务，请检查网络、代理设置或 profile origin 地址。',
    };
  }
  return {
    ...base,
    reachable: true,
    cli_status: 'unknown',
    cli_enabled: null,
    error_code: error.code,
    hint: error.message,
  };
}

async function probeAnonymousConnectivity(http: HttpClient): Promise<DoctorConnectivityState> {
  try {
    const response = await http.request<unknown>(SESSION_ENDPOINT);
    return {
      reachable: true,
      cli_status: 'enabled',
      cli_enabled: true,
      http_status: 200,
      endpoint: SESSION_ENDPOINT,
      request_id: response.meta.request_id,
    };
  } catch (error) {
    return connectivityFromError(error);
  }
}

function classifyLocalAuthState(state: Credentials | null): { canVerifyOnline: boolean; auth?: DoctorAuthState } {
  if (!state) {
    return {
      canVerifyOnline: false,
      auth: {
        authenticated: false,
        status: 'unauthenticated',
        code: 'LOGIN_REQUIRED',
        hint: '当前未登录，请运行 mmos-cli auth login --scopes all:read 完成网页授权。',
      },
    };
  }
  if (state.repair_required) {
    return {
      canVerifyOnline: false,
      auth: {
        authenticated: false,
        status: 'repair_required',
        code: 'REPAIR_REQUIRED',
        hint: '本地凭据状态不完整，请运行 mmos-cli auth login 重新授权。',
      },
    };
  }
  if (state.auth_invalid) {
    return {
      canVerifyOnline: false,
      auth: {
        authenticated: false,
        status: 'expired_or_revoked',
        code: 'LOGIN_REQUIRED',
        hint: '当前授权已被服务端撤销或失效，请运行 mmos-cli auth login 重新授权。',
      },
    };
  }
  if (!state.tokens && state.pending) {
    const expired = Date.parse(state.pending.expires_at) <= Date.now();
    return {
      canVerifyOnline: false,
      auth: {
        authenticated: false,
        status: expired ? 'unauthenticated' : 'pending_authorization',
        code: 'LOGIN_REQUIRED',
        hint: expired
          ? '先前的网页授权请求已过期，请重新运行 mmos-cli auth login --scopes all:read。'
          : '存在待确认的网页授权请求，请在浏览器确认后运行 mmos-cli auth wait，或重新执行 mmos-cli auth login。',
      },
    };
  }
  if (!state.tokens) {
    return {
      canVerifyOnline: false,
      auth: {
        authenticated: false,
        status: 'unauthenticated',
        code: 'LOGIN_REQUIRED',
        hint: '当前未登录，请运行 mmos-cli auth login --scopes all:read 完成网页授权。',
      },
    };
  }
  const refreshExpires = Date.parse(state.tokens.refresh_expires_at);
  if (!Number.isFinite(refreshExpires) || refreshExpires <= Date.now()) {
    return {
      canVerifyOnline: false,
      auth: {
        authenticated: false,
        status: 'expired_or_revoked',
        code: 'LOGIN_REQUIRED',
        hint: '当前登录凭据已过期，请运行 mmos-cli auth login 重新授权。',
      },
    };
  }
  return { canVerifyOnline: true };
}

export async function runDoctor(options: DoctorOptions): Promise<Envelope<DoctorReport>> {
  const distribution: 'market' | 'standalone' = options.catalog ? 'market' : 'standalone';
  const proxyEnv = hasProxyEnv();
  let selected = options.selectedProfile;
  if (!selected) {
    try {
      selected = await options.profiles.select(options.requestedProfile);
    } catch (error) {
      if (error instanceof CliError && error.code === 'PROFILE_REQUIRED' && !options.requestedProfile) {
        return result({
          profile: null,
          origin: null,
          cli_version: options.cliVersion,
          distribution,
          node: process.versions.node,
          platform: process.platform,
          config_dir: options.profiles.directory,
          secure_store: null,
          secure_store_status: 'skipped',
          proxy_env: proxyEnv,
          auth: {
            authenticated: false,
            status: 'unconfigured',
            code: 'PROFILE_REQUIRED',
            hint: '尚未配置 MMOS 服务环境，请运行 mmos-cli profile add work --url https://mmos.muchenai.com。',
          },
          connectivity: {
            reachable: null,
            cli_status: 'skipped',
            cli_enabled: null,
            endpoint: SESSION_ENDPOINT,
            hint: '未配置目标服务 origin，跳过服务端连通探测。',
          },
          schema_cache: {
            mode: options.catalog ? 'market' : 'bundled',
            ready: !options.catalog,
            ...(options.catalog ? { error_code: 'PROFILE_REQUIRED' } : {}),
          },
          update: evaluateCliUpdate(options.cliVersion, distribution),
          session: null,
        });
      }
      throw error;
    }
  }

  let schemaCache: DoctorSchemaCacheState = { mode: 'bundled', ready: true };
  if (options.catalog) {
    try {
      await new MarketCatalog(options.catalog, options.profiles.directory, selected.name, selected.origin).read();
      schemaCache = { mode: 'market', ready: true };
    } catch (error) {
      schemaCache = {
        mode: 'market',
        ready: false,
        error_code: error instanceof CliError ? error.code : 'LOCAL_FAILURE',
      };
    }
  }

  const http = (options.createHttp ?? (origin => new HttpClient(origin, undefined, { version: options.cliVersion, distribution })))(selected.origin);
  let store: CredentialStore | null = null;
  let secureStoreName: string | null = null;
  let secureStoreStatus: DoctorSecureStoreStatus = 'available';
  let secureStoreHint: string | undefined;
  let auth: DoctorAuthState | undefined;
  let connectivity: DoctorConnectivityState | undefined;
  let sessionData: unknown = null;
  let meta = result(null).meta;

  try {
    store = (options.createStore ?? ((dir, name, origin) => new CredentialStore(dir, name, origin)))(
      options.profiles.directory,
      selected.name,
      selected.origin,
    );
    secureStoreName = store.backendName;
  } catch (error) {
    const known = error instanceof CliError ? error : new CliError('SECURE_STORE_UNAVAILABLE', 6, 'OS secure store is unavailable');
    secureStoreStatus = known.code === 'SECURE_STORE_UNSUPPORTED' ? 'unsupported' : 'unavailable';
    secureStoreHint = known.message;
    auth = {
      authenticated: false,
      status: 'unknown',
      code: known.code,
      hint: known.message,
    };
  }

  if (store) {
    let localState: Credentials | null = null;
    let loadFailed = false;
    try {
      localState = await store.load();
    } catch (error) {
      loadFailed = true;
      const known = error instanceof CliError ? error : new CliError('SECURE_STORE_FAILED', 6, 'Failed to read local credentials');
      if (known.code === 'SECURE_STORE_UNAVAILABLE' || known.code === 'SECURE_STORE_UNSUPPORTED') {
        secureStoreStatus = known.code === 'SECURE_STORE_UNSUPPORTED' ? 'unsupported' : 'unavailable';
        secureStoreHint = known.message;
        auth = {
          authenticated: false,
          status: 'unknown',
          code: known.code,
          hint: known.message,
        };
      } else {
        secureStoreStatus = 'error';
        secureStoreHint = known.message;
        auth = {
          authenticated: false,
          status: 'repair_required',
          code: known.code,
          hint: known.message,
        };
      }
    }

    if (!loadFailed) {
      const localCheck = classifyLocalAuthState(localState);
      if (!localCheck.canVerifyOnline) {
        auth = localCheck.auth!;
      } else {
        const session = new Session(http, store);
        try {
          const status = await session.status();
          sessionData = status.data;
          meta = status.meta;
          auth = { authenticated: true, status: 'authenticated' };
          connectivity = {
            reachable: true,
            cli_status: 'enabled',
            cli_enabled: true,
            http_status: 200,
            endpoint: SESSION_ENDPOINT,
            request_id: status.meta.request_id,
          };
        } catch (error) {
          if (error instanceof CliError && ['AUTHENTICATION_REQUIRED', 'REFRESH_REUSED'].includes(error.code)) {
            auth = {
              authenticated: false,
              status: 'expired_or_revoked',
              code: error.code,
              hint: '当前授权已被服务端撤销或失效，请运行 mmos-cli auth login 重新授权。',
            };
            connectivity = connectivityFromError(error);
            if (error.code === 'REFRESH_REUSED') {
              connectivity = {
                reachable: true,
                cli_status: 'enabled',
                cli_enabled: true,
                http_status: error.envelope?.error?.http_status ?? 401,
                endpoint: SESSION_ENDPOINT,
                ...(error.envelope?.meta.request_id ? { request_id: error.envelope.meta.request_id } : {}),
                hint: '服务端可达且 CLI 开关已开启，但刷新令牌已被复用或失效，请重新登录。',
              };
            }
          } else if (error instanceof CliError && ['LOGIN_REQUIRED', 'REPAIR_REQUIRED', 'INSTANCE_MISMATCH'].includes(error.code)) {
            auth = {
              authenticated: false,
              status: error.code === 'REPAIR_REQUIRED' ? 'repair_required' : 'expired_or_revoked',
              code: error.code,
              hint: error.message,
            };
          } else {
            connectivity = connectivityFromError(error);
            const known = error instanceof CliError ? error : new CliError('LOCAL_FAILURE', 6, '无法验证当前登录状态');
            auth = {
              authenticated: false,
              status: 'unknown',
              code: known.code,
              hint: known.message,
            };
          }
        }
      }
    }
  }

  if (!connectivity) {
    connectivity = await probeAnonymousConnectivity(http);
  }

  return {
    ok: true,
    data: {
      profile: selected.name,
      origin: selected.origin,
      cli_version: options.cliVersion,
      distribution,
      node: process.versions.node,
      platform: process.platform,
      config_dir: options.profiles.directory,
      secure_store: secureStoreName,
      secure_store_status: secureStoreStatus,
      ...(secureStoreHint ? { secure_store_hint: secureStoreHint } : {}),
      proxy_env: proxyEnv,
      auth: auth ?? { authenticated: false, status: 'unauthenticated', code: 'LOGIN_REQUIRED' },
      connectivity,
      schema_cache: schemaCache,
      update: evaluateCliUpdate(options.cliVersion, distribution, http.lastServerVersionInfo),
      session: sessionData,
    },
    meta,
  };
}

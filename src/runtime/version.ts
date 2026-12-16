export interface ServerCliVersionInfo {
  latest_version?: string;
  min_version?: string;
}

export interface CliUpdateState {
  current_version: string;
  latest_version: string | null;
  min_version: string | null;
  update_available: boolean | null;
  update_required: boolean;
  status: 'up_to_date' | 'update_available' | 'update_required' | 'unknown';
  source: 'server' | 'none';
  channel: 'mc-work-market' | 'npm';
  hint: string;
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_PATTERN = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

function parseSemver(raw: unknown): ParsedSemver | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 32) return null;
  const match = SEMVER_PATTERN.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.') : [];
  for (const part of prerelease) {
    if (/^\d+$/.test(part) && part.length > 1 && part.startsWith('0')) return null;
  }
  return { major, minor, patch, prerelease };
}

export function normalizeSemver(raw: unknown): string | null {
  const parsed = parseSemver(raw);
  if (!parsed) return null;
  const core = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return parsed.prerelease.length ? `${core}-${parsed.prerelease.join('.')}` : core;
}

export function compareSemver(left: string, right: string): number {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return 0;
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) < Number(y) ? -1 : 1;
    if (xNum) return -1;
    if (yNum) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function extractFromObject(source: unknown): ServerCliVersionInfo {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  const record = source as Record<string, unknown>;
  const policy = record.cli_version_policy && typeof record.cli_version_policy === 'object' && !Array.isArray(record.cli_version_policy)
    ? record.cli_version_policy as Record<string, unknown>
    : undefined;
  const latest =
    normalizeSemver(record.latest_cli_version) ??
    normalizeSemver(policy?.latest_version) ??
    normalizeSemver(policy?.latest) ??
    undefined;
  const min =
    normalizeSemver(record.min_cli_version) ??
    normalizeSemver(policy?.min_version) ??
    normalizeSemver(policy?.min) ??
    undefined;
  return {
    ...(latest ? { latest_version: latest } : {}),
    ...(min ? { min_version: min } : {}),
  };
}

export function extractVersionInfoFromHeaders(headers?: Headers): ServerCliVersionInfo | undefined {
  if (!headers) return undefined;
  const latest = normalizeSemver(headers.get('x-mmos-cli-latest-version')) ?? undefined;
  const min = normalizeSemver(headers.get('x-mmos-cli-min-version')) ?? undefined;
  if (!latest && !min) return undefined;
  return {
    ...(latest ? { latest_version: latest } : {}),
    ...(min ? { min_version: min } : {}),
  };
}

export function mergeServerVersionInfo(
  fromHeaders?: ServerCliVersionInfo,
  envelope?: { data?: unknown; meta?: unknown },
): ServerCliVersionInfo | undefined {
  const fromData = extractFromObject(envelope?.data);
  const fromMeta = extractFromObject(envelope?.meta);
  const latest = fromHeaders?.latest_version ?? fromData.latest_version ?? fromMeta.latest_version;
  const min = fromHeaders?.min_version ?? fromData.min_version ?? fromMeta.min_version;
  if (!latest && !min) return undefined;
  return {
    ...(latest ? { latest_version: latest } : {}),
    ...(min ? { min_version: min } : {}),
  };
}

export function evaluateCliUpdate(
  currentVersion: string,
  distribution: 'market' | 'standalone',
  serverInfo?: ServerCliVersionInfo,
): CliUpdateState {
  const current = normalizeSemver(currentVersion) ?? currentVersion;
  const latest = normalizeSemver(serverInfo?.latest_version);
  const min = normalizeSemver(serverInfo?.min_version);
  const channel: 'mc-work-market' | 'npm' = distribution === 'market' ? 'mc-work-market' : 'npm';
  const upgradeGuide =
    distribution === 'market'
      ? '请前往 MC Work → 沐晨市场将 mmos-cli 更新至最新版本'
      : '建议切换至沐晨市场，或执行 npm install --global @muchenai/mmos-cli@latest 升级';

  if (!latest && !min) {
    return {
      current_version: current,
      latest_version: null,
      min_version: null,
      update_available: null,
      update_required: false,
      status: 'unknown',
      source: 'none',
      channel,
      hint: '服务端暂未返回 CLI 版本策略，无法自动判断是否有新版本；可在沐晨市场查看 mmos-cli 是否有可用更新。',
    };
  }

  const belowMin = Boolean(min && parseSemver(current) && compareSemver(current, min) < 0);
  const belowLatest = Boolean(latest && parseSemver(current) && compareSemver(current, latest) < 0);

  if (belowMin && min) {
    const target = latest && compareSemver(latest, min) > 0 ? latest : min;
    return {
      current_version: current,
      latest_version: latest,
      min_version: min,
      update_available: true,
      update_required: true,
      status: 'update_required',
      source: 'server',
      channel,
      hint: `当前 CLI 版本 ${current} 低于服务端最低要求 ${min}（建议更新至 ${target}），${upgradeGuide}。`,
    };
  }

  if (belowLatest && latest) {
    return {
      current_version: current,
      latest_version: latest,
      min_version: min,
      update_available: true,
      update_required: false,
      status: 'update_available',
      source: 'server',
      channel,
      hint: `检测到新版本 ${latest}（当前 ${current}），${upgradeGuide}。`,
    };
  }

  if (latest) {
    return {
      current_version: current,
      latest_version: latest,
      min_version: min,
      update_available: false,
      update_required: false,
      status: 'up_to_date',
      source: 'server',
      channel,
      hint: `当前 CLI 版本（${current}）已是最新。`,
    };
  }

  return {
    current_version: current,
    latest_version: null,
    min_version: min,
    update_available: null,
    update_required: false,
    status: 'up_to_date',
    source: 'server',
    channel,
    hint: `当前 CLI 版本（${current}）满足服务端最低版本要求（>= ${min}）。`,
  };
}

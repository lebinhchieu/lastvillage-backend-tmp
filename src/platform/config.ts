export interface Semver {
  major: number;
  minor: number;
  patch: number;
}

const SEMVER = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;

export function parseSemver(text: string): Semver | null {
  const m = SEMVER.exec(text.trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

/** Negative: a is older than b. Zero: equal. Positive: a is newer. Numbers, not strings. */
export function compareSemver(a: Semver, b: Semver): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

export interface LimitRule {
  max: number;
  windowMs: number;
}

/** Rate limits from contract S5. Each env variable sets `max` of one rule. */
export interface LimitsConfig {
  time: LimitRule;
  guestsPerMinute: LimitRule;
  guestsPerHour: LimitRule;
  redeemFailedPerMinute: LimitRule;
  redeemFailedPerHour: LimitRule;
  redeemAllPerMinute: LimitRule;
  linkCodePerHour: LimitRule;
  savePerMinute: LimitRule;
  accountDeletePerHour: LimitRule;
  profilePerMinute: LimitRule;
  applePerMinute: LimitRule;
  applePerHour: LimitRule;
  appleLinkPerHour: LimitRule;
}

export interface AppConfig {
  nodeEnv: string;
  port: number;
  logLevel: string;
  databasePath: string;
  trustProxyHops: number;
  enableDocs: boolean;
  minClientVersion: Semver;
  bodyLimitBytes: number;
  saveBlobMaxBytes: number;
  /** Apple client ids (bundle ids) accepted as `aud`. Empty: Apple sign-in answers 503 (OP-5). */
  appleClientIds: string[];
  limits: LimitsConfig;
}

const MINUTE = 60_000;
const HOUR = 3_600_000;
const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'];

type Env = Record<string, string | undefined>;

function intVar(env: Env, name: string, def: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Config ${name}="${raw}" is invalid: expected an integer from ${min} to ${max}`);
  }
  return n;
}

function boolVar(env: Env, name: string, def: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw === '') return def;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  throw new Error(`Config ${name}="${raw}" is invalid: expected true, false, 1 or 0`);
}

const CLIENT_ID = /^[A-Za-z0-9.-]{1,255}$/;

function clientIdsVar(env: Env, name: string): string[] {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return [];
  const ids = raw.split(',').map((part) => part.trim());
  if (ids.some((id) => !CLIENT_ID.test(id))) {
    throw new Error(`Config ${name} is invalid: expected comma-separated ids of letters, digits, dots and dashes`);
  }
  return ids;
}

/** Pure: reads only `env`. A bad value throws an Error with a clear message. */
export function loadConfig(env: Env): AppConfig {
  const rule = (name: string, def: number, windowMs: number): LimitRule => ({
    max: intVar(env, name, def, 1),
    windowMs,
  });

  const minRaw = env['MIN_CLIENT_VERSION'] || '0.0.0';
  const minClientVersion = parseSemver(minRaw);
  if (!minClientVersion) {
    throw new Error(`Config MIN_CLIENT_VERSION="${minRaw}" is invalid: expected MAJOR.MINOR.PATCH`);
  }

  const logLevel = env['LOG_LEVEL'] || 'info';
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new Error(`Config LOG_LEVEL="${logLevel}" is invalid: expected one of ${LOG_LEVELS.join(', ')}`);
  }

  return {
    nodeEnv: env['NODE_ENV'] || 'development',
    port: intVar(env, 'PORT', 3000, 0, 65535),
    logLevel,
    databasePath: env['DATABASE_PATH'] || './data/lastvil.db',
    trustProxyHops: intVar(env, 'TRUST_PROXY_HOPS', 0, 0, 10),
    enableDocs: boolVar(env, 'ENABLE_DOCS', false),
    minClientVersion,
    bodyLimitBytes: intVar(env, 'BODY_LIMIT_BYTES', 1_048_576, 1024),
    saveBlobMaxBytes: intVar(env, 'SAVE_BLOB_MAX_BYTES', 262_144, 1),
    appleClientIds: clientIdsVar(env, 'APPLE_CLIENT_IDS'),
    limits: {
      time: rule('LIMIT_TIME_PER_MIN', 60, MINUTE),
      guestsPerMinute: rule('LIMIT_GUESTS_PER_MIN', 10, MINUTE),
      guestsPerHour: rule('LIMIT_GUESTS_PER_HOUR', 300, HOUR),
      redeemFailedPerMinute: rule('LIMIT_REDEEM_FAILED_PER_MIN', 5, MINUTE),
      redeemFailedPerHour: rule('LIMIT_REDEEM_FAILED_PER_HOUR', 30, HOUR),
      redeemAllPerMinute: rule('LIMIT_REDEEM_ALL_PER_MIN', 60, MINUTE),
      linkCodePerHour: rule('LIMIT_LINK_CODE_PER_HOUR', 5, HOUR),
      savePerMinute: rule('LIMIT_SAVE_PER_MIN', 30, MINUTE),
      accountDeletePerHour: rule('LIMIT_ACCOUNT_DELETE_PER_HOUR', 3, HOUR),
      profilePerMinute: rule('LIMIT_PROFILE_PER_MIN', 30, MINUTE),
      applePerMinute: rule('LIMIT_APPLE_PER_MIN', 10, MINUTE),
      applePerHour: rule('LIMIT_APPLE_PER_HOUR', 300, HOUR),
      appleLinkPerHour: rule('LIMIT_APPLE_LINK_PER_HOUR', 5, HOUR),
    },
  };
}

/** Docs are served unless NODE_ENV is production and ENABLE_DOCS is not set (S7). */
export function docsEnabled(config: AppConfig): boolean {
  return config.nodeEnv !== 'production' || config.enableDocs;
}

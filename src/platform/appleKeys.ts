import { createPublicKey, type KeyObject } from 'node:crypto';
import type { Clock } from './clock.ts';
import { AppleUnavailableError, type AppleKeySource } from './appleToken.ts';

export const APPLE_KEYS_URL = 'https://appleid.apple.com/auth/keys';
/** Apple sends `Cache-Control: no-store`, so the server sets its own key life. */
export const TTL_MS = 3_600_000;
export const STALE_MAX_MS = 24 * 3_600_000;
export const UNKNOWN_KID_COOLDOWN_MS = 300_000;
export const FAIL_BACKOFF_MS = 30_000;
const FETCH_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 64 * 1024;
const MAX_KEYS = 20;

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error('no body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error('body too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Reads Apple's JWKS body: at most 20 RSA keys with string kid, n and e. Others are skipped. */
export function parseJwks(text: string): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>();
  const body: unknown = JSON.parse(text);
  const list = (body as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(list)) return keys;
  for (const item of list) {
    if (keys.size >= MAX_KEYS) break;
    const jwk = item as Record<string, unknown> | null;
    if (!jwk || jwk['kty'] !== 'RSA') continue;
    const { kid, n, e } = jwk;
    if (typeof kid !== 'string' || typeof n !== 'string' || typeof e !== 'string') continue;
    try {
      keys.set(kid, createPublicKey({ key: { kty: 'RSA', n, e }, format: 'jwk' }));
    } catch {
      // an unusable key is skipped
    }
  }
  return keys;
}

/** Apple's signing keys with their own cache (design-notes section 5). */
export class AppleKeys implements AppleKeySource {
  private readonly fetchFn: FetchFn;
  private readonly clock: Clock;
  private readonly url: string;
  private keys = new Map<string, KeyObject>();
  private fetchedAtMs = 0;
  private lastAttemptMs = -Infinity;
  private lastFailMs = -Infinity;
  private inflight: Promise<boolean> | null = null;

  constructor(fetchFn: FetchFn, clock: Clock, url: string = APPLE_KEYS_URL) {
    this.fetchFn = fetchFn;
    this.clock = clock;
    this.url = url;
  }

  private isFresh(now: number): boolean {
    return this.keys.size > 0 && now - this.fetchedAtMs < TTL_MS;
  }

  async get(kid: string): Promise<KeyObject | undefined> {
    const now = this.clock.nowMs();
    const fresh = this.isFresh(now);
    const known = this.keys.get(kid);
    if (fresh && known) return known;

    // `ok` is false only when a fetch failed, or was held back while the cache is stale or empty.
    let ok = true;
    if (this.inflight) {
      ok = await this.inflight;
    } else if (now - this.lastFailMs < FAIL_BACKOFF_MS) {
      ok = fresh;
    } else if (!fresh || now - this.lastAttemptMs >= UNKNOWN_KID_COOLDOWN_MS) {
      ok = await this.refresh();
    }

    const after = this.clock.nowMs();
    const found = this.keys.get(kid);
    if (found && after - this.fetchedAtMs < STALE_MAX_MS) return found;
    if (ok && this.isFresh(after)) return undefined;
    throw new AppleUnavailableError('keys_unavailable');
  }

  /** Single flight: callers that arrive during a fetch share its result. */
  private refresh(): Promise<boolean> {
    this.lastAttemptMs = this.clock.nowMs();
    const run = this.fetchKeys()
      .then((fetched) => {
        if (fetched.size === 0) throw new Error('no usable keys'); // never replaces the cache
        this.keys = fetched;
        this.fetchedAtMs = this.clock.nowMs();
        return true;
      })
      .catch(() => {
        this.lastFailMs = this.clock.nowMs();
        return false;
      })
      .finally(() => {
        this.inflight = null;
      });
    this.inflight = run;
    return run;
  }

  private async fetchKeys(): Promise<Map<string, KeyObject>> {
    const res = await this.fetchFn(this.url, {
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json' },
    });
    if (res.status !== 200) throw new Error('bad status');
    return parseJwks(await readCapped(res));
  }
}

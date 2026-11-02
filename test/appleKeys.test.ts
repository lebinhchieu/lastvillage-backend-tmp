import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AppleKeys,
  FAIL_BACKOFF_MS,
  STALE_MAX_MS,
  TTL_MS,
  UNKNOWN_KID_COOLDOWN_MS,
  parseJwks,
} from '../src/platform/appleKeys.ts';
import { AppleUnavailableError } from '../src/platform/appleToken.ts';
import { fakeFetch, jsonResponse, jwksFor, makeKeyPair } from './appleHelpers.ts';
import { FakeClock } from './helpers.ts';

const pair = makeKeyPair();
const jwks = () => jsonResponse(jwksFor([{ kid: 'k1', publicKey: pair.publicKey }]));

function setup() {
  const clock = new FakeClock();
  const f = fakeFetch(jwks);
  return { clock, f, keys: new AppleKeys(f.fn, clock) };
}

describe('AppleKeys cache (K1)', () => {
  it('fetches once, reuses a fresh key, refetches after 1 h', async () => {
    const { clock, f, keys } = setup();
    expect(await keys.get('k1')).toBeDefined();
    expect(await keys.get('k1')).toBeDefined();
    expect(f.calls()).toBe(1);
    clock.now += TTL_MS;
    await keys.get('k1');
    expect(f.calls()).toBe(2);
  });

  it('refetches for an unknown kid at most once per cooldown', async () => {
    const { clock, f, keys } = setup();
    await keys.get('k1');
    expect(await keys.get('x1')).toBeUndefined();
    expect(f.calls()).toBe(1); // inside the cooldown of the first fetch
    clock.now += UNKNOWN_KID_COOLDOWN_MS;
    expect(await keys.get('x2')).toBeUndefined();
    expect(await keys.get('x3')).toBeUndefined();
    expect(f.calls()).toBe(2); // one refetch, then the cooldown holds again
  });

  it('two concurrent calls make one fetch', async () => {
    const { f, keys } = setup();
    await Promise.all([keys.get('k1'), keys.get('k1')]);
    expect(f.calls()).toBe(1);
  });
});

describe('AppleKeys failures (K2)', () => {
  it('uses a stale cache under 24 h when the fetch fails, with a 30 s backoff', async () => {
    const { clock, f, keys } = setup();
    await keys.get('k1');
    f.respond(() => jsonResponse('down', 500));
    clock.now += TTL_MS;
    expect(await keys.get('k1')).toBeDefined();
    expect(f.calls()).toBe(2);
    clock.now += FAIL_BACKOFF_MS - 1;
    expect(await keys.get('k1')).toBeDefined();
    expect(f.calls()).toBe(2); // inside the backoff: no new fetch
    clock.now += 1;
    await keys.get('k1');
    expect(f.calls()).toBe(3);
  });

  it('throws AppleUnavailableError with no usable key: empty cache, or older than 24 h', async () => {
    const { clock, f, keys } = setup();
    f.respond(() => {
      throw new Error('network');
    });
    await expect(keys.get('k1')).rejects.toBeInstanceOf(AppleUnavailableError);
    await expect(keys.get('k1')).rejects.toBeInstanceOf(AppleUnavailableError);
    expect(f.calls()).toBe(1); // the second call is inside the backoff

    f.respond(jwks);
    clock.now += FAIL_BACKOFF_MS;
    await keys.get('k1');
    f.respond(() => jsonResponse('down', 503));
    clock.now += STALE_MAX_MS;
    await expect(keys.get('k1')).rejects.toBeInstanceOf(AppleUnavailableError);
  });

  it('a 200 with zero usable keys is a failure and keeps the old cache', async () => {
    const { clock, f, keys } = setup();
    await keys.get('k1');
    f.respond(() => jsonResponse({ keys: [{ kty: 'EC', kid: 'e1' }] }));
    clock.now += TTL_MS;
    expect(await keys.get('k1')).toBeDefined();
    clock.now += FAIL_BACKOFF_MS;
    f.respond(jwks);
    await keys.get('k1');
    expect(f.calls()).toBe(3);
  });
});

describe('Apple JWKS parser (K3)', () => {
  it('reads the real Apple JWKS from 2026-11-02: 3 usable RSA keys', () => {
    const text = readFileSync(new URL('./fixtures/apple-jwks-2026-11-02.json', import.meta.url), 'utf8');
    const parsed = parseJwks(text);
    expect(parsed.size).toBe(3);
    for (const key of parsed.values()) {
      expect(key.asymmetricKeyType).toBe('rsa');
      expect(key.asymmetricKeyDetails?.modulusLength).toBe(2048);
    }
  });
});

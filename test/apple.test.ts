import { afterEach, describe, expect, it } from 'vitest';
import { CryptoRandom } from '../src/platform/random.ts';
import { BUNDLE_ID, fakeFetch, goodClaims, jsonResponse, jwksFor, makeKeyPair, signToken } from './appleHelpers.ts';
import { CLIENT_HEADERS, makeApp, type TestApp } from './helpers.ts';

const pair = makeKeyPair();
const attacker = makeKeyPair();
const RAW = 'raw-nonce-0123456789';
const KID = 'test-kid';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

const bearer = (token: string) => ({ ...CLIENT_HEADERS, authorization: `Bearer ${token}` });

async function start(env: Record<string, string> = {}) {
  const f = fakeFetch(() => jsonResponse(jwksFor([{ kid: KID, publicKey: pair.publicKey }])));
  const t = await makeApp({ APPLE_CLIENT_IDS: BUNDLE_ID, ...env }, { random: new CryptoRandom(), fetch: f.fn });
  current = t;
  return { t, f };
}

/** A token signed by the test key; `sub` picks the Apple identity. */
const tokenFor = (t: TestApp, sub = 'sub-one', extra: Record<string, unknown> = {}) =>
  signToken(pair.privateKey, goodClaims(t.clock.now, RAW, { sub, ...extra }), { kid: KID });

const r9 = (t: TestApp, identityToken: unknown, nonce: unknown = RAW, headers: Record<string, string> = CLIENT_HEADERS) =>
  t.app.inject({ method: 'POST', url: '/v1/auth/apple', headers, payload: { identityToken, nonce } as object });
const r10 = (t: TestApp, bearerToken: string, identityToken: unknown, nonce: unknown = RAW) =>
  t.app.inject({ method: 'POST', url: '/v1/account/apple', headers: bearer(bearerToken), payload: { identityToken, nonce } as object });
const guest = async (t: TestApp) =>
  (await t.app.inject({ method: 'POST', url: '/v1/guests', headers: CLIENT_HEADERS, payload: {} })).json<{ accountId: string; token: string }>();

const withoutRequestId = (body: Record<string, unknown>) => {
  const { requestId: _ignored, ...rest } = body;
  return rest;
};

describe('R9 token failures (V1, V2)', () => {
  it('every rejection gives the same 403; a good token gives 200', async () => {
    const { t } = await start({ LIMIT_APPLE_PER_MIN: '100' });
    const c = (extra: Record<string, unknown> = {}) => goodClaims(t.clock.now, RAW, extra);
    const sign = (claims: unknown, header: Record<string, unknown> = {}, key = pair.privateKey) =>
      signToken(key, claims, { kid: KID, ...header });
    const goodToken = sign(c());
    const [h, , s] = goodToken.split('.') as [string, string, string];
    const tamperedPayload = Buffer.from(JSON.stringify({ ...c(), sub: 'someone-else' })).toString('base64url');
    const noSub = (() => {
      const { sub: _s, ...rest } = c();
      return rest;
    })();
    const noNonce = (() => {
      const { nonce: _n, ...rest } = c();
      return rest;
    })();
    const rows: [string, unknown][] = [
      ['alg none', sign(c(), { alg: 'none' })],
      ['alg HS256', sign(c(), { alg: 'HS256' })],
      ['jwk header, attacker key', sign(c(), { jwk: attacker.publicKey.export({ format: 'jwk' }) }, attacker.privateKey)],
      ['unknown kid', sign(c(), { kid: 'nope' })],
      ['tampered payload', `${h}.${tamperedPayload}.${s}`],
      ['wrong iss', sign(c({ iss: 'https://evil.example' }))],
      ['wrong aud', sign(c({ aud: 'com.other.app' }))],
      ['expired beyond leeway', sign(c({ exp: Math.floor(t.clock.now / 1000) - 120 }))],
      ['nonce wrong', signToken(pair.privateKey, goodClaims(t.clock.now, 'a-different-nonce-1234'), { kid: KID })],
      ['nonce missing', sign(noNonce)],
      ['sub missing', sign(noSub)],
      ['payload null', sign('null')],
      ['payload array', sign('[1,2]')],
      ['payload garbage', sign('not json at all')],
      ['not a jwt', 'garbage'],
    ];

    const seen = new Set<string>();
    for (const [name, token] of rows) {
      const res = await r9(t, token);
      expect(res.statusCode, name).toBe(403);
      const body = res.json<Record<string, unknown>>();
      expect(body['code'], name).toBe('apple_token_invalid');
      seen.add(JSON.stringify({ status: res.statusCode, ...withoutRequestId(body) }));
    }
    expect(seen.size).toBe(1); // status, code and message identical for every reason

    expect((await r9(t, goodToken)).statusCode).toBe(200);
  });
});

describe('not configured and key fetch (K4, K5)', () => {
  it('K4: empty APPLE_CLIENT_IDS gives 503 apple_unavailable and never calls fetch', async () => {
    const { t, f } = await start({ APPLE_CLIENT_IDS: '' });
    const res = await r9(t, tokenFor(t));
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: 'apple_unavailable' });
    const g = await guest(t);
    expect((await r10(t, g.token, tokenFor(t))).statusCode).toBe(503);
    expect(f.calls()).toBe(0);
  });

  it('K5: while the key fetch is pending, other requests are served (no network inside a transaction)', async () => {
    let release: (r: Response) => void = () => undefined;
    const f = fakeFetch(() => new Promise<Response>((resolve) => (release = resolve)));
    const t2 = await makeApp({ APPLE_CLIENT_IDS: BUNDLE_ID }, { random: new CryptoRandom(), fetch: f.fn });
    current = t2;
    const pending = r9(t2, tokenFor(t2));
    while (f.calls() === 0) await new Promise((resolve) => setImmediate(resolve));
    expect((await t2.app.inject({ method: 'POST', url: '/v1/guests', headers: CLIENT_HEADERS, payload: {} })).statusCode).toBe(201);
    release(jsonResponse(jwksFor([{ kid: KID, publicKey: pair.publicKey }])));
    expect((await pending).statusCode).toBe(200);
  });
});

describe('R9 sign in (R9a, R9b, D2)', () => {
  it('R9a: creates an account, then signs in again with a different token for the same identity', async () => {
    const { t } = await start();
    const first = (await r9(t, tokenFor(t), RAW, { ...CLIENT_HEADERS, authorization: 'Bearer not-a-real-token' })).json<Record<string, unknown>>();
    expect(first).toMatchObject({ created: true, hasSave: false, revision: 0, appleLinked: true, displayName: '' });
    expect(first['playerId']).toMatch(/^LV-\d{6}$/);
    const token1 = first['token'] as string;

    const put = await t.app.inject({
      method: 'PUT',
      url: '/v1/save',
      headers: bearer(token1),
      payload: { writeId: 'w1', baseRevision: 0, clientSaveVersion: 1, blob: 'saved' },
    });
    expect(put.statusCode).toBe(200);

    t.clock.now += 1000; // a different token (new iat)
    const second = (await r9(t, tokenFor(t))).json<Record<string, unknown>>();
    expect(second).toMatchObject({ created: false, accountId: first['accountId'], hasSave: true, revision: 1, playerId: first['playerId'] });
    expect(second['token']).not.toBe(token1);
    const old = await t.app.inject({ method: 'GET', url: '/v1/profile', headers: bearer(token1) });
    expect(old.statusCode).toBe(200);
    expect(old.json()).toMatchObject({ appleLinked: true });
  });

  it('R9b: two simultaneous calls with one new identity make one account', async () => {
    const { t } = await start();
    const token = tokenFor(t);
    const [a, b] = (await Promise.all([r9(t, token), r9(t, token)])).map((r) => r.json<Record<string, unknown>>());
    expect(a!['accountId']).toBe(b!['accountId']);
    expect(a!['token']).not.toBe(b!['token']);
    expect([a!['created'], b!['created']].sort()).toEqual([false, true]);
  });

  it('D2: after R8 the same identity makes a new account with a larger player number', async () => {
    const { t } = await start();
    const first = (await r9(t, tokenFor(t))).json<Record<string, unknown>>();
    const del = await t.app.inject({ method: 'DELETE', url: '/v1/account', headers: bearer(first['token'] as string) });
    expect(del.statusCode).toBe(200);
    const again = (await r9(t, tokenFor(t))).json<Record<string, unknown>>();
    expect(again['created']).toBe(true);
    expect(again['accountId']).not.toBe(first['accountId']);
    expect(Number((again['playerId'] as string).slice(3))).toBeGreaterThan(Number((first['playerId'] as string).slice(3)));
    const stale = await t.app.inject({ method: 'GET', url: '/v1/profile', headers: bearer(first['token'] as string) });
    expect(stale.statusCode).toBe(401);
  });
});

describe('R10 link (R10a, R10b)', () => {
  it('R10a: links a Guest, repeats as 200, and refuses the two conflicts without a change', async () => {
    const { t } = await start();
    const a = await guest(t);
    const linked = await r10(t, a.token, tokenFor(t, 'sub-a'));
    expect(linked.statusCode).toBe(200);
    expect(linked.json()).toMatchObject({ appleLinked: true, displayName: '' });
    expect((await r10(t, a.token, tokenFor(t, 'sub-a'))).statusCode).toBe(200); // idempotent
    expect((await t.app.inject({ method: 'GET', url: '/v1/profile', headers: bearer(a.token) })).json()).toMatchObject({ appleLinked: true });

    const b = await guest(t);
    const inUse = await r10(t, b.token, tokenFor(t, 'sub-a'));
    expect(inUse.statusCode).toBe(409);
    expect(inUse.json()).toMatchObject({ code: 'apple_identity_in_use' });
    expect(inUse.json()).not.toHaveProperty('serverRevision');
    expect((await t.app.inject({ method: 'GET', url: '/v1/profile', headers: bearer(b.token) })).json()).toMatchObject({ appleLinked: false });

    const other = await r10(t, a.token, tokenFor(t, 'sub-b'));
    expect(other.statusCode).toBe(409);
    expect(other.json()).toMatchObject({ code: 'account_already_linked' });
    // The identity of the first link still signs in to account a.
    expect((await r9(t, tokenFor(t, 'sub-a'))).json()).toMatchObject({ accountId: a.accountId, created: false });
    // After the 409 on R10 the same token still works on R9 (client flow step 2).
    expect((await r9(t, tokenFor(t, 'sub-b'))).json()).toMatchObject({ created: true });
  });

  it('R10b: a bad bearer is 401 before the body or Apple is looked at', async () => {
    const { t, f } = await start();
    const res = await t.app.inject({ method: 'POST', url: '/v1/account/apple', headers: bearer('nope'), payload: { garbage: true } });
    expect(res.statusCode).toBe(401);
    expect(f.calls()).toBe(0);
  });
});

describe('limits (L1)', () => {
  it('R9 has its own per-IP bucket and the 429 comes before any fetch', async () => {
    const { t, f } = await start({ LIMIT_APPLE_PER_MIN: '1' });
    await guest(t); // R3 does not use the R9 bucket
    expect((await r9(t, 'garbage')).statusCode).toBe(403);
    const limited = await r9(t, tokenFor(t));
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(f.calls()).toBe(0);
  });

  it('R10 is limited per account and the 429 comes before any fetch', async () => {
    const { t, f } = await start({ LIMIT_APPLE_LINK_PER_HOUR: '1' });
    const a = await guest(t);
    expect((await r10(t, a.token, 'garbage')).statusCode).toBe(403);
    const limited = await r10(t, a.token, tokenFor(t));
    expect(limited.statusCode).toBe(429);
    expect(f.calls()).toBe(0);
    const b = await guest(t); // another account has its own bucket
    expect((await r10(t, b.token, 'garbage')).statusCode).toBe(403);
  });
});

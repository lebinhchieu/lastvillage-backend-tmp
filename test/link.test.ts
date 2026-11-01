import { afterEach, describe, expect, it } from 'vitest';
import { FailureCounter } from '../src/platform/failureCounter.ts';
import * as linkCode from '../src/platform/linkCode.ts';
import { CryptoRandom } from '../src/platform/random.ts';
import { CLIENT_HEADERS, FakeClock, FixedRandom, makeApp, type MakeAppOptions, type TestApp } from './helpers.ts';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

async function start(env: Record<string, string> = {}, options: MakeAppOptions = {}): Promise<TestApp> {
  current = await makeApp(env, { random: new CryptoRandom(), ...options });
  return current;
}

async function guest(t: TestApp): Promise<Record<string, string>> {
  const res = await t.app.inject({ method: 'POST', url: '/v1/guests', headers: CLIENT_HEADERS, payload: {} });
  return { ...CLIENT_HEADERS, authorization: `Bearer ${(res.json() as { token: string }).token}` };
}

const makeCode = (t: TestApp, headers: Record<string, string>) =>
  t.app.inject({ method: 'POST', url: '/v1/link-codes', headers, payload: {} });
const redeem = (t: TestApp, code: unknown, ip = '10.0.0.1') =>
  t.app.inject({ method: 'POST', url: '/v1/link-codes/redeem', headers: CLIENT_HEADERS, remoteAddress: ip, payload: { code } });
const code = async (t: TestApp, headers: Record<string, string>) => (await makeCode(t, headers)).json<{ code: string }>().code;
const withoutRequestId = (body: unknown) => {
  const { requestId: _ignored, ...rest } = body as Record<string, unknown>;
  return rest;
};

describe('code format and normalisation (BAC-14, BAC-16)', () => {
  it('spellings and look-alikes give one code; the generator uses the injected Random', () => {
    const a = linkCode.normalise('7k3m9qxd');
    expect(a).toBe('7K3M9QXD');
    expect(linkCode.normalise('7K3M-9QXD')).toBe(a);
    expect(linkCode.normalise(' 7k3m 9qxd ')).toBe(a);
    expect(linkCode.normalise('lO0I-1l1O')).toBe('10011110');
    expect(linkCode.normalise('7K3M9QX')).toBeNull();
    expect(linkCode.normalise('7K3M9QXU')).toBeNull(); // U is not in the alphabet
    // Bytes 1,2,3,4,5 give the 5-bit groups 0,4,1,0,6,1,0,5.
    expect(linkCode.generate(new FixedRandom())).toBe('04106105');
    expect(linkCode.format('04106105')).toBe('0410-6105');
  });

  it('R4 returns XXXX-XXXX and expiresAtMs = Server Time + 10 minutes, exactly', async () => {
    const t = await start();
    const res = await makeCode(t, await guest(t));
    expect(res.statusCode).toBe(200);
    const body = res.json<{ code: string; expiresAtMs: number; serverTimeMs: number }>();
    expect(body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(body.serverTimeMs).toBe(t.clock.now);
    expect(body.expiresAtMs).toBe(t.clock.now + 600_000);
  });
});

describe('R5 redeem answers (BAC-17, 18, 19)', () => {
  it('works once; used, expired and unknown codes give the same status, code and message', async () => {
    const t = await start();
    const h = await guest(t);
    const c = await code(t, h);
    const ok = await redeem(t, c);
    expect(ok.statusCode).toBe(200);
    const used = await redeem(t, c);
    const unknown = await redeem(t, 'ZZZZ-ZZZZ');
    const expiring = await code(t, h);
    t.clock.now += 600_000;
    const expired = await redeem(t, expiring);
    for (const r of [used, unknown, expired]) expect(r.statusCode).toBe(404);
    expect(withoutRequestId(used.json())).toEqual({ code: 'link_code_invalid', message: expect.any(String) });
    expect(withoutRequestId(unknown.json())).toEqual(withoutRequestId(used.json()));
    expect(withoutRequestId(expired.json())).toEqual(withoutRequestId(used.json()));
  });

  it('is valid at expiresAtMs - 1 and invalid at expiresAtMs', async () => {
    const t = await start();
    const h = await guest(t);
    const c = await code(t, h);
    t.clock.now += 599_999;
    expect((await redeem(t, c)).statusCode).toBe(200);
    t.clock.now -= 599_999;
    const c2 = await code(t, h);
    t.clock.now += 600_000;
    expect((await redeem(t, c2)).statusCode).toBe(404);
  });

  it('a malformed code is the same 404 and counts as a failed try; only a missing, non-string or over-long code is 400', async () => {
    const t = await start({ LIMIT_REDEEM_FAILED_PER_MIN: '2' });
    const unknown = await redeem(t, 'ZZZZ-ZZZZ');
    for (const bad of ['short', 'ABCD-EFG!']) {
      const r = await redeem(t, bad, '10.0.0.2');
      expect(r.statusCode).toBe(404);
      expect(withoutRequestId(r.json())).toEqual(withoutRequestId(unknown.json()));
    }
    // Two malformed tries from 10.0.0.2 used the limit of 2.
    expect((await redeem(t, 'ZZZZ-ZZZZ', '10.0.0.2')).statusCode).toBe(429);
    for (const bad of [undefined, 12345, 'x'.repeat(65)]) {
      const r = await redeem(t, bad, '10.0.0.3');
      expect(r.statusCode).toBe(400);
      expect(r.json()).toMatchObject({ code: 'invalid_request' });
    }
    // 400s did not count: 10.0.0.3 still has its full allowance.
    expect((await redeem(t, 'ZZZZ-ZZZZ', '10.0.0.3')).statusCode).toBe(404);
  });
});

describe('R4 newest code only (BAC-14b)', () => {
  it('a new code ends the earlier unused one', async () => {
    const t = await start();
    const h = await guest(t);
    const c1 = await code(t, h);
    const c2 = await code(t, h);
    expect((await redeem(t, c1)).statusCode).toBe(404);
    expect((await redeem(t, c2)).statusCode).toBe(200);
  });

  it('two parallel R4 calls leave exactly one live code', async () => {
    const t = await start();
    const h = await guest(t);
    const [a, b] = await Promise.all([makeCode(t, h), makeCode(t, h)]);
    const results = await Promise.all([a, b].map((r) => redeem(t, r.json<{ code: string }>().code)));
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 404]);
  });
});

describe('R5 redeem result (BAC-15, BAC-21)', () => {
  it('gives a new token for the code account; old tokens stay valid; hasSave and revision match; the save is untouched', async () => {
    const t = await start();
    const a = await guest(t);
    await t.app.inject({
      method: 'PUT',
      url: '/v1/save',
      headers: a,
      payload: { writeId: 'w1', baseRevision: 0, clientSaveVersion: 1, blob: 'cloud' },
    });
    const res = await redeem(t, await code(t, a));
    expect(res.statusCode).toBe(200);
    const body = res.json<{ accountId: string; token: string; hasSave: boolean; revision: number; serverTimeMs: number }>();
    expect(body).toMatchObject({ hasSave: true, revision: 1, serverTimeMs: t.clock.now });
    const b = { ...CLIENT_HEADERS, authorization: `Bearer ${body.token}` };
    expect(b.authorization).not.toBe(a.authorization);
    const readB = await t.app.inject({ method: 'GET', url: '/v1/save', headers: b });
    expect(readB.json()).toMatchObject({ hasSave: true, revision: 1, blob: 'cloud' });
    const readA = await t.app.inject({ method: 'GET', url: '/v1/save', headers: a });
    expect(readA.statusCode).toBe(200);
    expect(readA.json()).toMatchObject({ revision: 1 });
  });

  it('an account with no save redeems with hasSave:false and revision 0', async () => {
    const t = await start();
    const res = await redeem(t, await code(t, await guest(t)));
    expect(res.json()).toMatchObject({ hasSave: false, revision: 0 });
  });

  it('runs in one transaction: a failure after the code is spent leaves it unspent', async () => {
    let fail = false;
    const t = await start(
      {},
      {
        tweak: (deps) => {
          const real = deps.uow;
          deps.uow = {
            run: (fn) =>
              real.run((repos) =>
                fn({
                  ...repos,
                  credentials: {
                    ...repos.credentials,
                    insert: async (row) => {
                      if (fail) throw new Error('boom');
                      return repos.credentials.insert(row);
                    },
                  },
                }),
              ),
          };
        },
      },
    );
    const c = await code(t, await guest(t));
    fail = true;
    expect((await redeem(t, c)).statusCode).toBe(500);
    fail = false;
    expect((await redeem(t, c)).statusCode).toBe(200);
  });
});

describe('failed-redeem limit (BAC-20)', () => {
  it('5 failures in a minute block the 6th even with the correct code; after the window it works; successes do not count', async () => {
    const t = await start({ LIMIT_LINK_CODE_PER_HOUR: '100' });
    const h = await guest(t);
    // Many successful redeems from one IP do not trigger the limit.
    for (let i = 0; i < 8; i++) expect((await redeem(t, await code(t, h), '10.0.0.9')).statusCode).toBe(200);
    for (let i = 0; i < 5; i++) expect((await redeem(t, 'ZZZZ-ZZZZ', '10.0.0.9')).statusCode).toBe(404);
    expect((await redeem(t, 'ZZZZ-ZZZZ', '10.0.0.9')).statusCode).toBe(429);
  });

  it('blocks the 6th request with 429 even for the correct code, then recovers after the window', async () => {
    const t = await start({ LIMIT_LINK_CODE_PER_HOUR: '100' });
    const h = await guest(t);
    for (let i = 0; i < 5; i++) expect((await redeem(t, 'ZZZZ-ZZZZ')).statusCode).toBe(404);
    const good = await code(t, h);
    const blocked = await redeem(t, good);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ code: 'rate_limited' });
    expect(blocked.json<{ retryAfterSec: number }>().retryAfterSec).toBe(60);
    expect(blocked.headers['retry-after']).toBe('60');
    // Another IP is not affected.
    expect((await redeem(t, 'ZZZZ-ZZZZ', '10.0.0.8')).statusCode).toBe(404);
    t.clock.now += 60_000;
    expect((await redeem(t, good)).statusCode).toBe(200);
  });

  it('the counter prunes old keys', () => {
    const clock = new FakeClock();
    const counter = new FailureCounter(clock, [{ max: 5, windowMs: 60_000 }]);
    for (let i = 0; i < 100; i++) counter.record(`ip${i}`);
    expect(counter.size()).toBe(100);
    clock.now += 61_000;
    expect(counter.blockedForSec('other')).toBeNull();
    expect(counter.size()).toBe(0);
  });
});

describe('plugin caps (429 shape only)', () => {
  it('R4 allows N per hour per account, then 429 with retryAfterSec', async () => {
    const t = await start({ LIMIT_LINK_CODE_PER_HOUR: '2' });
    const h = await guest(t);
    expect((await makeCode(t, h)).statusCode).toBe(200);
    expect((await makeCode(t, h)).statusCode).toBe(200);
    const res = await makeCode(t, h);
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'rate_limited', retryAfterSec: expect.any(Number) });
  });

  it('R5 all-attempts cap per IP gives 429', async () => {
    const t = await start({ LIMIT_REDEEM_ALL_PER_MIN: '2' });
    await redeem(t, 'ZZZZ-ZZZZ');
    await redeem(t, 'ZZZZ-ZZZZ');
    const res = await redeem(t, 'ZZZZ-ZZZZ');
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'rate_limited' });
  });
});

describe('logs', () => {
  it('hold no Link Code or token', async () => {
    const t = await start({ LOG_LEVEL: 'info' });
    const h = await guest(t);
    const c = await code(t, h);
    const res = await redeem(t, c);
    const token = res.json<{ token: string }>().token;
    const logs = t.rawLogs();
    expect(logs).not.toContain(c);
    expect(logs).not.toContain(linkCode.normalise(c)!);
    expect(logs).not.toContain(token);
  });
});

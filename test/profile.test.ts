import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { AppError } from '../src/domain/errors.ts';
import { CryptoRandom } from '../src/platform/random.ts';
import { ProfileService } from '../src/services/profileService.ts';
import { CLIENT_HEADERS, makeApp, type TestApp } from './helpers.ts';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

const bearer = (token: string) => ({ ...CLIENT_HEADERS, authorization: `Bearer ${token}` });

async function start(env: Record<string, string> = {}) {
  const t = await makeApp(env, { random: new CryptoRandom() });
  current = t;
  const res = await t.app.inject({ method: 'POST', url: '/v1/guests', headers: CLIENT_HEADERS, payload: {} });
  return { t, guest: res.json() as { accountId: string; token: string } & Record<string, unknown> };
}

const getProfile = (t: TestApp, token: string) => t.app.inject({ method: 'GET', url: '/v1/profile', headers: bearer(token) });
const putName = (t: TestApp, token: string, displayName: unknown) =>
  t.app.inject({ method: 'PUT', url: '/v1/profile', headers: bearer(token), payload: { displayName } });

describe('profile (R11, R12)', () => {
  it('P1: a new Guest has an empty name, an LV- id with 6 digits and no Apple link; R3 carries no playerId', async () => {
    const { t, guest } = await start();
    expect(guest).not.toHaveProperty('playerId');
    const res = await getProfile(t, guest.token);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ displayName: '', playerId: 'LV-000001', appleLinked: false, serverTimeMs: t.clock.now });
  });

  it('P2: R12 stores the normalised name, R11 returns it, the same value again is 200, a bad field is 400', async () => {
    const { t, guest } = await start();
    const first = await putName(t, guest.token, '  Café  '); // NFD e + acute, padded
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ displayName: 'Café', playerId: 'LV-000001' });
    expect((await getProfile(t, guest.token)).json()).toMatchObject({ displayName: 'Café' });
    expect((await putName(t, guest.token, 'Café')).statusCode).toBe(200);

    for (const payload of [{}, { displayName: 5 }, { displayName: null }]) {
      const res = await t.app.inject({ method: 'PUT', url: '/v1/profile', headers: bearer(guest.token), payload });
      expect(res.statusCode).toBe(400);
    }
    // Bounded by the schema before any normalising work.
    const huge = await putName(t, guest.token, 'a'.repeat(201));
    expect(huge).toMatchObject({ statusCode: 400 });
    expect(huge.json()).toMatchObject({ code: 'invalid_request' });
    expect((await getProfile(t, guest.token)).json()).toMatchObject({ displayName: 'Café' });
  });

  it('P3: R12 rules, one row per risk', async () => {
    const { t, guest } = await start({ LIMIT_PROFILE_PER_MIN: '100' });
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}'; // 7 code points, ZWJ joined
    const accepted: [string, string][] = [
      ['a'.repeat(20), 'a'.repeat(20)],
      ['\u{1F600}'.repeat(20), '\u{1F600}'.repeat(20)], // 20 code points, 40 UTF-16 units
      [family, family],
      ['é', 'é'], // NFD to NFC
    ];
    for (const [input, stored] of accepted) {
      const res = await putName(t, guest.token, input);
      expect({ input, status: res.statusCode }).toEqual({ input, status: 200 });
      expect(res.json()).toMatchObject({ displayName: stored });
    }
    const rejected = [
      'a'.repeat(21),
      '\u{1F600}'.repeat(21),
      '',
      '    　 ', // spaces only
      'ab\ncd', // control
      'ab​cd', // zero-width space
      '‍‍', // only ZWJ
      '️', // only a variation selector
    ];
    for (const input of rejected) {
      const res = await putName(t, guest.token, input);
      expect({ input, status: res.statusCode, code: res.json().code }).toEqual({ input, status: 400, code: 'invalid_request' });
    }
    // A rejected write changes nothing.
    expect((await getProfile(t, guest.token)).json()).toMatchObject({ displayName: 'é' });
  });

  it('P4: a missing profile row answers 401 unauthorized, never 500', async () => {
    const { t } = await start();
    const service = new ProfileService(t.deps.uow, t.deps.clock);
    const gone = randomUUID();
    for (const call of [() => service.get(gone), () => service.setName(gone, 'Name')]) {
      const err = await call().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AppError);
      expect(err).toMatchObject({ code: 'unauthorized', httpStatus: 401 });
    }
  });

  it('L1: R11 and R12 share one bucket per account; the 429 has the S1 shape; a bad token is 401', async () => {
    const { t, guest } = await start({ LIMIT_PROFILE_PER_MIN: '2' });
    expect((await getProfile(t, guest.token)).statusCode).toBe(200);
    expect((await putName(t, guest.token, 'Ann')).statusCode).toBe(200);
    const limited = await getProfile(t, guest.token);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect((await getProfile(t, 'not-a-token')).statusCode).toBe(401);
  });
});

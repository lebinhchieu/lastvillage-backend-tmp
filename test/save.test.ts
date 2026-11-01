import { afterEach, describe, expect, it } from 'vitest';
import { CryptoRandom } from '../src/platform/random.ts';
import { CLIENT_HEADERS, makeApp, type TestApp } from './helpers.ts';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
});

async function start(env: Record<string, string> = {}): Promise<TestApp> {
  current = await makeApp(env, { random: new CryptoRandom() });
  return current;
}

async function guest(t: TestApp): Promise<Record<string, string>> {
  const res = await t.app.inject({ method: 'POST', url: '/v1/guests', headers: CLIENT_HEADERS, payload: {} });
  return { ...CLIENT_HEADERS, authorization: `Bearer ${(res.json() as { token: string }).token}` };
}

interface Put {
  writeId?: string;
  baseRevision?: number;
  clientSaveVersion?: number;
  blob?: string;
}
const put = (t: TestApp, headers: Record<string, string>, p: Put = {}) =>
  t.app.inject({
    method: 'PUT',
    url: '/v1/save',
    headers,
    payload: { writeId: 'w1', baseRevision: 0, clientSaveVersion: 1, blob: 'b', ...p },
  });
const get = (t: TestApp, headers: Record<string, string>) => t.app.inject({ method: 'GET', url: '/v1/save', headers });

describe('R6 GET /v1/save', () => {
  it('returns 200 hasSave:false with zero values when nothing is saved', async () => {
    const t = await start();
    const res = await get(t, await guest(t));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ hasSave: false, revision: 0, clientSaveVersion: 0, blob: '', updatedAtMs: 0, serverTimeMs: t.clock.now });
  });
});

describe('R7 PUT /v1/save (S2)', () => {
  it('first write, normal write, and GET round trip with clientSaveVersion and the exact blob', async () => {
    const t = await start();
    const h = await guest(t);
    const first = await put(t, h, { writeId: 'a', baseRevision: 0, clientSaveVersion: 3, blob: '{"x":1}' });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ revision: 1, updatedAtMs: t.clock.now, serverTimeMs: t.clock.now });
    t.clock.now += 1000;
    const blob = 'héllo "{}" \u{1F600}\n';
    const second = await put(t, h, { writeId: 'b', baseRevision: 1, clientSaveVersion: 4, blob });
    expect(second.json()).toMatchObject({ revision: 2 });
    const read = (await get(t, h)).json();
    expect(read).toMatchObject({ hasSave: true, revision: 2, clientSaveVersion: 4, blob, updatedAtMs: t.clock.now });
  });

  it('stale baseRevision gives 409 with the server copy and stores nothing; two writers with one base give one 200 and one 409', async () => {
    const t = await start();
    const h = await guest(t);
    await put(t, h, { writeId: 'a', baseRevision: 0, clientSaveVersion: 3, blob: 'one' });
    const win = await put(t, h, { writeId: 'b', baseRevision: 1, clientSaveVersion: 3, blob: 'two' });
    const lose = await put(t, h, { writeId: 'c', baseRevision: 1, clientSaveVersion: 9, blob: 'three' });
    expect(win.statusCode).toBe(200);
    expect(lose.statusCode).toBe(409);
    expect(lose.json()).toMatchObject({ code: 'revision_conflict', serverRevision: 2, clientSaveVersion: 3, blob: 'two' });
    expect((lose.json() as { updatedAtMs: number }).updatedAtMs).toBe(t.clock.now);
    expect((await get(t, h)).json()).toMatchObject({ revision: 2, blob: 'two', clientSaveVersion: 3 });
    // First-write race (BAC-09): base 0 when a save already exists.
    expect((await put(t, h, { writeId: 'd', baseRevision: 0 })).statusCode).toBe(409);
  });

  it('replay: same writeId after success returns 200 with the same revision and does not rewrite; after another device wrote it is 409', async () => {
    const t = await start();
    const h = await guest(t);
    await put(t, h, { writeId: 'a', baseRevision: 0, blob: 'one' });
    const wroteAt = t.clock.now;
    t.clock.now += 1000;
    const retry = await put(t, h, { writeId: 'a', baseRevision: 0, blob: 'one' });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ revision: 1, updatedAtMs: wroteAt });
    expect((await get(t, h)).json()).toMatchObject({ revision: 1, blob: 'one', updatedAtMs: wroteAt });

    await put(t, h, { writeId: 'b', baseRevision: 1, blob: 'two' }); // another device wrote
    const late = await put(t, h, { writeId: 'a', baseRevision: 0, blob: 'one' });
    expect(late.statusCode).toBe(409);
    expect(late.json()).toMatchObject({ serverRevision: 2, blob: 'two' });
    // Replay on the normal-write path too.
    const retryB = await put(t, h, { writeId: 'b', baseRevision: 1, blob: 'two' });
    expect(retryB.statusCode).toBe(200);
    expect(retryB.json()).toMatchObject({ revision: 2 });
  });

  it('rejects clientSaveVersion 0, a non-integer version and an empty blob with 400 invalid_request', async () => {
    const t = await start();
    const h = await guest(t);
    for (const p of [{ clientSaveVersion: 0 }, { clientSaveVersion: 1.5 }, { blob: '' }]) {
      const res = await put(t, h, p);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'invalid_request' });
    }
    expect((await get(t, h)).json()).toMatchObject({ hasSave: false });
  });
});

describe('blob size cap (UTF-8 bytes)', () => {
  const CAP = 262144;

  it('accepts exactly 262144 non-ASCII bytes and 100 KiB; rejects 262145 bytes with 413 and keeps the stored save', async () => {
    const t = await start();
    const h = await guest(t);
    const exact = 'é'.repeat(CAP / 2); // 2 bytes each, 131072 characters
    expect(Buffer.byteLength(exact, 'utf8')).toBe(CAP);
    const ok = await put(t, h, { writeId: 'a', baseRevision: 0, blob: exact });
    expect(ok.statusCode).toBe(200);
    expect((await get(t, h)).json()).toMatchObject({ blob: exact });

    const over = exact + 'a'; // 262145 bytes, only 131073 characters
    const big = await put(t, h, { writeId: 'b', baseRevision: 1, blob: over });
    expect(big.statusCode).toBe(413);
    expect(big.json()).toMatchObject({ code: 'payload_too_large', requestId: expect.any(String) });
    expect((await get(t, h)).json()).toMatchObject({ revision: 1, blob: exact });

    const h2 = await guest(t);
    expect((await put(t, h2, { blob: 'x'.repeat(100 * 1024) })).statusCode).toBe(200);
  });

  it('accepts 262144 control characters (about 1.5 MiB as JSON) and stores them byte for byte', async () => {
    const t = await start();
    const h = await guest(t);
    const blob = '\u0001'.repeat(CAP);
    const res = await put(t, h, { blob });
    expect(res.statusCode).toBe(200);
    expect((await get(t, h)).json()).toMatchObject({ blob });
  });
});

describe('rate limit', () => {
  it('R6 and R7 share one bucket per account; 429 has the S1 shape', async () => {
    const t = await start({ LIMIT_SAVE_PER_MIN: '2' });
    const h = await guest(t);
    expect((await get(t, h)).statusCode).toBe(200);
    expect((await put(t, h)).statusCode).toBe(200);
    const third = await get(t, h);
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ code: 'rate_limited', retryAfterSec: expect.any(Number), requestId: expect.any(String) });
    // Another account has its own bucket.
    expect((await get(t, await guest(t))).statusCode).toBe(200);
  });
});

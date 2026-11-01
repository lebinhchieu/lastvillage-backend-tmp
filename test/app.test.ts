import { Type } from 'typebox';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageError } from '../src/domain/errors.ts';
import { makeLimiter } from '../src/plugins/rateLimit.ts';
import { SystemClock } from '../src/platform/clock.ts';
import { loadConfig } from '../src/platform/config.ts';
import { CLIENT_HEADERS, makeApp, type TestApp } from './helpers.ts';

let current: TestApp | undefined;
afterEach(async () => {
  await current?.app.close();
  current = undefined;
  vi.restoreAllMocks();
});

async function setup(env: Record<string, string> = {}): Promise<TestApp> {
  current = await makeApp(env);
  return current;
}

const ERROR_KEYS = ['blob', 'clientSaveVersion', 'code', 'message', 'requestId', 'retryAfterSec', 'serverRevision', 'updatedAtMs'];

describe('errors (S1)', () => {
  it('any thrown error, schema failure and unknown route give the S1 shape with the request id', async () => {
    const { app } = await setup();
    app.get('/test/boom', async () => {
      throw new Error('secret SQL text C:\\path\\file.ts');
    });
    app.post('/test/schema', { schema: { body: Type.Object({ n: Type.Integer() }) } }, async () => ({}));

    const boom = await app.inject({ method: 'GET', url: '/test/boom', headers: { ...CLIENT_HEADERS, 'x-request-id': 'req-123' } });
    expect(boom.statusCode).toBe(500);
    expect(boom.headers['x-request-id']).toBe('req-123');
    expect(boom.json()).toEqual({ code: 'internal_error', message: 'Internal server error', requestId: 'req-123' });
    expect(boom.body).not.toMatch(/secret|stack|\.ts/);

    const bad = await app.inject({ method: 'POST', url: '/test/schema', headers: CLIENT_HEADERS, payload: { n: 'x' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('invalid_request');
    expect(bad.json().requestId).toBe(bad.headers['x-request-id']);

    const malformed = await app.inject({
      method: 'POST',
      url: '/test/schema',
      headers: { ...CLIENT_HEADERS, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().code).toBe('invalid_request');

    const missing = await app.inject({ method: 'GET', url: '/nope', headers: CLIENT_HEADERS });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('not_found');
    expect(Object.keys(missing.json()).every((k) => ERROR_KEYS.includes(k))).toBe(true);
  });

  it('a body over the limit gives 413 payload_too_large', async () => {
    const { app } = await setup({ BODY_LIMIT_BYTES: '1024' });
    app.post('/test/echo', async () => ({}));
    const res = await app.inject({
      method: 'POST',
      url: '/test/echo',
      headers: { ...CLIENT_HEADERS, 'content-type': 'application/json' },
      payload: JSON.stringify({ pad: 'x'.repeat(2000) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('payload_too_large');
  });

  it('a StorageError gives 503 unavailable', async () => {
    const { app } = await setup();
    app.get('/test/storage', async () => {
      throw new StorageError('disk I/O error at /var/db');
    });
    const res = await app.inject({ method: 'GET', url: '/test/storage', headers: CLIENT_HEADERS });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('unavailable');
    expect(res.body).not.toContain('/var/db');
  });
});

describe('client version (S6)', () => {
  it('missing or unparsable gives 400, below minimum 426, equal and newer pass (numbers, not strings)', async () => {
    const { app } = await setup();
    app.get('/test/ok', async () => ({ ok: true }));
    const get = (version?: string) =>
      app.inject({ method: 'GET', url: '/test/ok', headers: version === undefined ? {} : { 'x-client-version': version } });

    expect((await get()).statusCode).toBe(400);
    expect((await get('banana')).json().code).toBe('invalid_request');
    expect((await get('1.9')).statusCode).toBe(400);
    const old = await get('1.8.9');
    expect(old.statusCode).toBe(426);
    expect(old.json().code).toBe('upgrade_required');
    expect((await get('1.9.0')).statusCode).toBe(200);
    expect((await get('1.10.0')).statusCode).toBe(200);
  });

  it('health, time and docs are exempt, and a client-version failure does not use up the IP limit', async () => {
    const { app } = await setup();
    const limit = makeLimiter(app, [{ max: 1, windowMs: 60_000 }]);
    app.get('/test/limited', { onRequest: [limit] }, async () => ({}));
    expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/time' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/docs/json' })).statusCode).toBe(200);

    const old = { 'x-client-version': '1.0.0' };
    expect((await app.inject({ method: 'GET', url: '/test/limited', headers: old })).statusCode).toBe(426);
    expect((await app.inject({ method: 'GET', url: '/test/limited', headers: old })).statusCode).toBe(426);
    expect((await app.inject({ method: 'GET', url: '/test/limited', headers: CLIENT_HEADERS })).statusCode).toBe(200);
  });
});

describe('time (R2) and clock', () => {
  it('GET /v1/time returns serverTimeMs from the injected Clock', async () => {
    const { app, clock } = await setup();
    clock.now = 1_800_000_000_123;
    const res = await app.inject({ method: 'GET', url: '/v1/time' });
    expect(res.json()).toEqual({ serverTimeMs: 1_800_000_000_123 });
  });

  it('SystemClock never goes back and stays within 2 s of Date.now()', () => {
    const clock = new SystemClock();
    expect(Math.abs(clock.nowMs() - Date.now())).toBeLessThan(2000);
    const real = Date.now();
    const spy = vi.spyOn(Date, 'now');
    spy.mockReturnValue(real + 5000);
    const high = clock.nowMs();
    spy.mockReturnValue(real); // the system clock steps back
    expect(clock.nowMs()).toBe(high);
  });
});

describe('swagger (S7)', () => {
  it('/docs/json is generated from the route schemas; production hides it unless ENABLE_DOCS', async () => {
    const dev = await setup();
    const spec = (await dev.app.inject({ method: 'GET', url: '/docs/json' })).json();
    expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(['/health', '/v1/time']));
    await dev.app.close();

    const prod = await setup({ NODE_ENV: 'production' });
    const hidden = await prod.app.inject({ method: 'GET', url: '/docs/json' });
    expect(hidden.statusCode).toBe(404);
    expect(hidden.json().code).toBe('not_found');
    await prod.app.close();

    const on = await setup({ NODE_ENV: 'production', ENABLE_DOCS: 'true' });
    expect((await on.app.inject({ method: 'GET', url: '/docs/json' })).statusCode).toBe(200);
  });
});

describe('logs', () => {
  it('redact authorization and hold only IP, method, route, status, time and request id', async () => {
    const t = await setup({ LOG_LEVEL: 'trace' });
    const res = await t.app.inject({
      method: 'GET',
      url: '/v1/time?token=QUERYSECRET',
      headers: { authorization: 'Bearer TOKENSECRET', 'x-request-id': 'req-9' },
      remoteAddress: '10.1.2.3',
    });
    expect(res.statusCode).toBe(200);
    const lines = t.logs();
    expect(lines.length).toBeGreaterThan(0);
    expect(t.rawLogs()).not.toMatch(/TOKENSECRET|QUERYSECRET/);

    const allowed = ['level', 'time', 'reqId', 'req', 'res', 'responseTime', 'msg'];
    for (const line of lines) {
      expect(Object.keys(line).every((k) => allowed.includes(k))).toBe(true);
      expect(line['reqId']).toBe('req-9');
      if (line['req']) expect(line['req']).toEqual({ method: 'GET', url: '/v1/time', remoteAddress: '10.1.2.3' });
    }
    expect(lines.some((l) => (l['res'] as { statusCode?: number } | undefined)?.statusCode === 200)).toBe(true);
  });
});

describe('rate limit helper', () => {
  it('gives 429 rate_limited with retryAfterSec and Retry-After in the S1 shape', async () => {
    const { app } = await setup();
    const limit = makeLimiter(app, [{ max: 2, windowMs: 60_000 }]);
    app.get('/test/limited', { onRequest: [limit] }, async () => ({ ok: true }));
    const hit = () => app.inject({ method: 'GET', url: '/test/limited', headers: CLIENT_HEADERS });
    expect((await hit()).statusCode).toBe(200);
    expect((await hit()).statusCode).toBe(200);
    const res = await hit();
    expect(res.statusCode).toBe(429);
    const body = res.json();
    expect(body.code).toBe('rate_limited');
    expect(body.retryAfterSec).toBeGreaterThanOrEqual(1);
    expect(body.requestId).toBe(res.headers['x-request-id']);
    expect(res.headers['retry-after']).toBe(String(body.retryAfterSec));
  });

  it('ignores a spoofed X-Forwarded-For when TRUST_PROXY_HOPS is 0', async () => {
    const { app } = await setup();
    const limit = makeLimiter(app, [{ max: 1, windowMs: 60_000 }]);
    app.get('/test/limited', { onRequest: [limit] }, async () => ({ ok: true }));
    const hit = (xff: string) =>
      app.inject({ method: 'GET', url: '/test/limited', headers: { ...CLIENT_HEADERS, 'x-forwarded-for': xff }, remoteAddress: '10.0.0.1' });
    expect((await hit('1.1.1.1')).statusCode).toBe(200);
    expect((await hit('2.2.2.2')).statusCode).toBe(429);
  });
});

describe('config', () => {
  it('stops with a clear message on a bad value', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT="abc"/);
    expect(() => loadConfig({ MIN_CLIENT_VERSION: '1.2' })).toThrow(/MIN_CLIENT_VERSION/);
    expect(loadConfig({}).limits.savePerMinute.max).toBe(30);
  });
});

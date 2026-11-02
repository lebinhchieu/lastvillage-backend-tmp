import type { FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import { afterEach } from 'vitest';
import { buildApp } from '../src/app.ts';
import { composeDeps } from '../src/compositionRoot.ts';
import type { AppDeps } from '../src/deps.ts';
import type { FetchFn } from '../src/platform/appleKeys.ts';
import type { Clock } from '../src/platform/clock.ts';
import { loadConfig } from '../src/platform/config.ts';
import type { Random } from '../src/platform/random.ts';

export class FakeClock implements Clock {
  now: number;
  constructor(now = 1_793_600_000_000) {
    this.now = now;
  }
  nowMs(): number {
    return this.now;
  }
}

/** Returns the same bytes (1, 2, 3...) on every call, so ids are predictable. */
export class FixedRandom implements Random {
  bytes(length: number): Uint8Array {
    return Uint8Array.from({ length }, (_, i) => i + 1);
  }
}

/** Test defaults. Tests lower limits to small numbers and never wait for a real window. */
export const TEST_ENV: Record<string, string> = {
  LOG_LEVEL: 'silent',
  DATABASE_PATH: ':memory:',
  MIN_CLIENT_VERSION: '1.9.0',
  LIMIT_TIME_PER_MIN: '1000',
};

export const CLIENT_HEADERS = { 'x-client-version': '1.9.0' };

export interface TestApp {
  app: FastifyInstance;
  deps: AppDeps;
  clock: FakeClock;
  logs: () => Record<string, unknown>[];
  rawLogs: () => string;
}

/** Fetches made by the default test `fetch`. Any entry fails the test (see the `afterEach` below). */
const strayFetches: string[] = [];

afterEach(() => {
  const stray = strayFetches.splice(0);
  if (stray.length > 0) throw new Error(`a test reached fetch without a fake: ${stray.join(', ')}`);
});

/** Default `fetch` for tests: it never reaches the network and fails the test that calls it. */
const failingFetch: FetchFn = async (url) => {
  strayFetches.push(String(url));
  throw new Error('test fetch is not stubbed');
};

export interface MakeAppOptions {
  /** The fake `fetch` for Apple's key URL. The default fails the test if it is called. */
  fetch?: FetchFn;
  /** Replaces the default `FixedRandom` (for example `CryptoRandom` when tokens must differ). */
  random?: Random;
  /** Lets a test replace a dependency (for example the unit of work) before the app is built. */
  tweak?: (deps: AppDeps) => void;
}

/** Builds the app through `composeDeps` + `buildApp(deps)` with a fake Clock and a captured log stream. */
export async function makeApp(env: Record<string, string> = {}, options: MakeAppOptions = {}): Promise<TestApp> {
  const clock = new FakeClock();
  const { deps, close } = composeDeps(loadConfig({ ...TEST_ENV, ...env }), {
    clock,
    random: options.random ?? new FixedRandom(),
    fetch: options.fetch ?? failingFetch,
  });
  options.tweak?.(deps);
  let text = '';
  const logStream = new Writable({
    write(chunk, _enc, done) {
      text += String(chunk);
      done();
    },
  });
  const app = await buildApp(deps, { logStream });
  app.addHook('onClose', async () => close());
  return {
    app,
    deps,
    clock,
    rawLogs: () => text,
    logs: () =>
      text
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

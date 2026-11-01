import { buildApp } from './app.ts';
import { SystemClock } from './platform/clock.ts';
import { loadConfig } from './platform/config.ts';
import { CryptoRandom } from './platform/random.ts';

// The only place that listens. Task 07 replaces this wiring with the composition root.
let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

const app = await buildApp({ clock: new SystemClock(), random: new CryptoRandom(), config });
await app.listen({ port: config.port, host: '0.0.0.0' });

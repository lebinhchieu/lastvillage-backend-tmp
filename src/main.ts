import { buildApp } from './app.ts';
import { composeDeps } from './compositionRoot.ts';
import { loadConfig } from './platform/config.ts';

// The only place that listens.
let config;
try {
  config = loadConfig(process.env);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}

const { deps, close } = composeDeps(config);
const app = await buildApp(deps);
app.addHook('onClose', async () => close());
await app.listen({ port: config.port, host: '0.0.0.0' });

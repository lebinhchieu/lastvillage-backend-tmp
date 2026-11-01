import Fastify, { type FastifyInstance } from 'fastify';
import type { Writable } from 'node:stream';
import type { AppDeps } from './deps.ts';
import { registerClientVersionCheck } from './plugins/clientVersion.ts';
import { registerErrorHandlers } from './plugins/errorHandler.ts';
import { registerRateLimit } from './plugins/rateLimit.ts';
import { registerSwagger } from './plugins/swagger.ts';
import { uuidV4 } from './platform/random.ts';
import { registerRoutes } from './routes/index.ts';

const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface BuildOptions {
  /** Tests pass a stream to capture log lines. */
  logStream?: Writable;
}

/**
 * Builds the app from its dependencies. It does not listen and does not call `ready()`, so a test can
 * add its own routes first. Hook order on every route: request id, version check, IP limit
 * (route `onRequest`), auth, account limit (`preValidation`), body validation.
 */
export async function buildApp(deps: AppDeps, options: BuildOptions = {}): Promise<FastifyInstance> {
  const { config, random } = deps;

  const app = Fastify({
    logger: {
      level: config.logLevel,
      base: null, // no pid or hostname in log lines
      ...(options.logStream ? { stream: options.logStream } : {}),
      redact: { paths: ['req.headers.authorization', 'headers.authorization'], censor: '[Redacted]' },
      serializers: {
        // Only method, path without query, and the client IP. Never headers, body or query string.
        req: (req: { method: string; url: string; ip: string }) => ({
          method: req.method,
          url: req.url.split('?')[0],
          remoteAddress: req.ip,
        }),
      },
    },
    // Use the caller's id only if it is short and plain; otherwise make one.
    genReqId: (req) => {
      const given = req.headers['x-request-id'];
      return typeof given === 'string' && REQUEST_ID.test(given) ? given : uuidV4(random);
    },
    // Trust exactly N proxy hops (0 = trust none, so X-Forwarded-For is ignored).
    trustProxy: (_address: string, hop: number) => hop < config.trustProxyHops,
    bodyLimit: config.bodyLimitBytes,
  });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  registerErrorHandlers(app);
  registerClientVersionCheck(app, config.minClientVersion);
  await registerRateLimit(app);
  await registerSwagger(app, config);
  await registerRoutes(app, deps);
  return app;
}

import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { AppDeps } from '../deps.ts';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';
import { makeLimiter } from '../plugins/rateLimit.ts';
import { TimeService } from '../services/timeService.ts';

/** R2: server time, the source for the AFK reward. Exempt from the version check. */
export const timeRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async (app, { deps }) => {
  const time = new TimeService(deps.clock);
  const ipLimit = makeLimiter(app, [deps.config.limits.time]);

  app.get(
    '/v1/time',
    {
      onRequest: [ipLimit],
      schema: {
        tags: ['time'],
        summary: 'Server time',
        response: {
          200: Type.Object({ serverTimeMs: Type.Integer() }),
          429: ErrorBodySchema,
          500: ErrorBodySchema,
        },
      },
    },
    async () => ({ serverTimeMs: time.serverTimeMs() }),
  );
};

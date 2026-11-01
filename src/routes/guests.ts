import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { AppDeps } from '../deps.ts';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';
import { makeLimiter } from '../plugins/rateLimit.ts';
import { AuthService } from '../services/authService.ts';

/** R3: create a Guest (a Cloud Account and its first device token). */
export const guestRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async (app, { deps }) => {
  const auth = new AuthService(deps.uow, deps.repos.credentials, deps.clock, deps.random);
  const { guestsPerMinute, guestsPerHour } = deps.config.limits;
  const ipLimit = makeLimiter(app, [guestsPerMinute, guestsPerHour]);

  app.post(
    '/v1/guests',
    {
      onRequest: [ipLimit],
      schema: {
        tags: ['guests'],
        summary: 'Create a Guest',
        body: Type.Object({}),
        response: {
          201: Type.Object({
            accountId: Type.String(),
            token: Type.String(),
            revision: Type.Integer(),
            serverTimeMs: Type.Integer(),
          }),
          400: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (_request, reply) => reply.status(201).send(await auth.createGuest()),
  );
};

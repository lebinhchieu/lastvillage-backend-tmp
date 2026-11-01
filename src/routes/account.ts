import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { AppDeps } from '../deps.ts';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';
import { makeLimiter } from '../plugins/rateLimit.ts';
import { AuthService } from '../services/authService.ts';

/** R8: delete the Cloud Account (hard delete, one transaction). */
export const accountRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async (app, { deps }) => {
  const auth = new AuthService(deps.uow, deps.repos.credentials, deps.clock, deps.random);
  // Per account. Route hooks run after the app-level auth hook, so `request.auth` is set here.
  const accountLimit = makeLimiter(app, [deps.config.limits.accountDeletePerHour], (request) => request.auth!.accountId);

  app.delete(
    '/v1/account',
    {
      config: { auth: true },
      preValidation: [accountLimit],
      schema: {
        tags: ['account'],
        summary: 'Delete the Cloud Account',
        response: {
          200: Type.Object({ deleted: Type.Literal(true) }),
          400: ErrorBodySchema,
          401: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => {
      await auth.deleteAccount(request.auth!.accountId);
      return { deleted: true as const };
    },
  );
};

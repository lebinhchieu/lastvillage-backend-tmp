import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { AppError } from '../domain/errors.ts';
import type { AppDeps } from '../deps.ts';
import { FailureCounter } from '../platform/failureCounter.ts';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';
import { makeLimiter } from '../plugins/rateLimit.ts';
import { LinkService } from '../services/linkService.ts';

/** R4 and R5. */
export const linkRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async (app, { deps }) => {
  const { limits } = deps.config;
  const failures = new FailureCounter(deps.clock, [limits.redeemFailedPerMinute, limits.redeemFailedPerHour]);
  const links = new LinkService(deps.uow, deps.clock, deps.random, failures);
  const makeLimit = makeLimiter(app, [limits.linkCodePerHour], (request) => request.auth!.accountId);
  const redeemAllLimit = makeLimiter(app, [limits.redeemAllPerMinute]);

  app.post(
    '/v1/link-codes',
    {
      config: { auth: true },
      preValidation: [makeLimit],
      schema: {
        tags: ['link'],
        summary: 'Make a Link Code (ends the earlier unused one)',
        body: Type.Object({}),
        response: {
          200: Type.Object({ code: Type.String(), expiresAtMs: Type.Integer(), serverTimeMs: Type.Integer() }),
          400: ErrorBodySchema,
          401: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => links.createCode(request.auth!.accountId),
  );

  app.post(
    '/v1/link-codes/redeem',
    {
      onRequest: [redeemAllLimit],
      // Fastify's validator turns the number 12345 into the string "12345". The contract says a
      // non-string `code` is 400, so check the raw body before validation runs.
      preValidation: [
        async (request) => {
          const raw = (request.body as { code?: unknown } | null | undefined)?.code;
          if (typeof raw !== 'string') throw new AppError('invalid_request', 400, 'Request does not match the schema');
        },
      ],
      schema: {
        tags: ['link'],
        summary: 'Redeem a Link Code on another device',
        // Any string up to 64 characters: format errors reach the service and answer 404.
        body: Type.Object({ code: Type.String({ maxLength: 64 }) }),
        response: {
          200: Type.Object({
            accountId: Type.String(),
            token: Type.String(),
            hasSave: Type.Boolean(),
            revision: Type.Integer(),
            serverTimeMs: Type.Integer(),
          }),
          400: ErrorBodySchema,
          404: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => links.redeem(request.body.code, request.ip),
  );
};

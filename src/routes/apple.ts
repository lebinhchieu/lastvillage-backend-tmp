import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { AppDeps } from '../deps.ts';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';
import { makeLimiter } from '../plugins/rateLimit.ts';
import { AppleAuthService, type RejectReason } from '../services/appleAuthService.ts';

const AppleBody = Type.Object({
  // Over 4096 is a schema failure (400). Empty reaches the verifier (403).
  identityToken: Type.String({ maxLength: 4096 }),
  nonce: Type.String({ minLength: 16, maxLength: 128 }),
});

/** R9 and R10. */
export const appleRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async (app, { deps }) => {
  const { limits } = deps.config;
  const service = new AppleAuthService(deps.uow, deps.appleKeys, deps.clock, deps.random, deps.config.appleClientIds);
  // R9 has its own per-IP bucket (R3 does not share it); the 429 comes before any fetch.
  const ipLimit = makeLimiter(app, [limits.applePerMinute, limits.applePerHour]);
  const linkLimit = makeLimiter(app, [limits.appleLinkPerHour], (request) => request.auth!.accountId);

  app.post(
    '/v1/auth/apple',
    {
      onRequest: [ipLimit],
      schema: {
        tags: ['apple'],
        summary: 'Sign in with an Apple identity token (creates the account if new)',
        body: AppleBody,
        response: {
          200: Type.Object({
            created: Type.Boolean(),
            accountId: Type.String(),
            token: Type.String(),
            hasSave: Type.Boolean(),
            revision: Type.Integer(),
            displayName: Type.String(),
            playerId: Type.String(),
            appleLinked: Type.Boolean(),
            serverTimeMs: Type.Integer(),
          }),
          400: ErrorBodySchema,
          403: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => {
      // The reason is the only thing logged: a closed code, never the token, claims or nonce.
      const onReject = (reason: RejectReason) => request.log.info({ reason }, 'apple verify failed');
      return service.signIn(request.body.identityToken, request.body.nonce, onReject);
    },
  );

  app.post(
    '/v1/account/apple',
    {
      config: { auth: true },
      preValidation: [linkLimit],
      schema: {
        tags: ['apple'],
        summary: 'Link an Apple identity to this account',
        body: AppleBody,
        response: {
          200: Type.Object({
            displayName: Type.String(),
            playerId: Type.String(),
            appleLinked: Type.Boolean(),
            serverTimeMs: Type.Integer(),
          }),
          400: ErrorBodySchema,
          401: ErrorBodySchema,
          403: ErrorBodySchema,
          409: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => {
      const onReject = (reason: RejectReason) => request.log.info({ reason }, 'apple verify failed');
      return service.link(request.auth!.accountId, request.body.identityToken, request.body.nonce, onReject);
    },
  );
};

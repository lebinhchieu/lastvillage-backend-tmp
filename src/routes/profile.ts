import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { AppError } from '../domain/errors.ts';
import type { AppDeps } from '../deps.ts';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';
import { makeLimiter } from '../plugins/rateLimit.ts';
import { ProfileService } from '../services/profileService.ts';

const ProfileSchema = Type.Object({
  displayName: Type.String(),
  playerId: Type.String(),
  appleLinked: Type.Boolean(),
  serverTimeMs: Type.Integer(),
});

/**
 * Fastify's default Ajv turns the number 5 into the string "5". A name must really be a string, so
 * this hook checks the raw body before validation runs (contract R12: a non-string name is 400).
 */
async function requireStringName(request: { body: unknown }): Promise<void> {
  const body = request.body as { displayName?: unknown } | null;
  if (typeof body !== 'object' || body === null || typeof body.displayName !== 'string') {
    throw new AppError('invalid_request', 400, 'Request does not match the schema');
  }
}

/** R11 and R12. */
export const profileRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async (app, { deps }) => {
  const profiles = new ProfileService(deps.uow, deps.clock);
  // One hook, so R11 and R12 share one bucket per account.
  const accountLimit = makeLimiter(app, [deps.config.limits.profilePerMinute], (request) => request.auth!.accountId);

  app.get(
    '/v1/profile',
    {
      config: { auth: true },
      preValidation: [accountLimit],
      schema: {
        tags: ['profile'],
        summary: 'Read the profile',
        response: { 200: ProfileSchema, 401: ErrorBodySchema, 426: ErrorBodySchema, 429: ErrorBodySchema, 500: ErrorBodySchema, 503: ErrorBodySchema },
      },
    },
    async (request) => profiles.get(request.auth!.accountId),
  );

  app.put(
    '/v1/profile',
    {
      config: { auth: true },
      preValidation: [accountLimit, requireStringName],
      schema: {
        tags: ['profile'],
        summary: 'Change the display name',
        body: Type.Object({ displayName: Type.String({ maxLength: 200 }) }),
        response: {
          200: ProfileSchema,
          400: ErrorBodySchema,
          401: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => profiles.setName(request.auth!.accountId, request.body.displayName),
  );
};

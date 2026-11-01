import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import type { AppDeps } from '../deps.ts';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';
import { makeLimiter } from '../plugins/rateLimit.ts';
import { SaveService } from '../services/saveService.ts';

/** JSON escaping can grow a blob up to 6x (control characters), plus room for the other fields. */
const SAVE_BODY_LIMIT_FACTOR = 6;
const SAVE_BODY_LIMIT_EXTRA = 4096;

/** R6 and R7. */
export const saveRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async (app, { deps }) => {
  const saves = new SaveService(deps.repos.saves, deps.clock, deps.config.saveBlobMaxBytes);
  // One hook, so R6 and R7 share one bucket per account.
  const accountLimit = makeLimiter(app, [deps.config.limits.savePerMinute], (request) => request.auth!.accountId);
  const bodyLimit = Math.max(deps.config.bodyLimitBytes, SAVE_BODY_LIMIT_FACTOR * deps.config.saveBlobMaxBytes + SAVE_BODY_LIMIT_EXTRA);

  app.get(
    '/v1/save',
    {
      config: { auth: true },
      preValidation: [accountLimit],
      schema: {
        tags: ['save'],
        summary: 'Read the Cloud Save',
        response: {
          200: Type.Object({
            hasSave: Type.Boolean(),
            revision: Type.Integer(),
            clientSaveVersion: Type.Integer(),
            blob: Type.String(),
            updatedAtMs: Type.Integer(),
            serverTimeMs: Type.Integer(),
          }),
          401: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => saves.getSave(request.auth!.accountId),
  );

  app.put(
    '/v1/save',
    {
      config: { auth: true },
      bodyLimit,
      preValidation: [accountLimit],
      schema: {
        tags: ['save'],
        summary: 'Write the Cloud Save (compare-and-swap on revision)',
        body: Type.Object({
          writeId: Type.String({ minLength: 1, maxLength: 100 }),
          baseRevision: Type.Integer({ minimum: 0 }),
          clientSaveVersion: Type.Integer({ minimum: 1 }),
          blob: Type.String({ minLength: 1 }),
        }),
        response: {
          200: Type.Object({ revision: Type.Integer(), updatedAtMs: Type.Integer(), serverTimeMs: Type.Integer() }),
          400: ErrorBodySchema,
          401: ErrorBodySchema,
          409: ErrorBodySchema,
          413: ErrorBodySchema,
          426: ErrorBodySchema,
          429: ErrorBodySchema,
          500: ErrorBodySchema,
          503: ErrorBodySchema,
        },
      },
    },
    async (request) => saves.putSave(request.auth!.accountId, request.body),
  );
};

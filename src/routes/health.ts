import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { Type } from 'typebox';
import { ErrorBodySchema } from '../plugins/errorHandler.ts';

/** R1: liveness for ops. Not versioned, not rate limited. */
export const healthRoutes: FastifyPluginAsyncTypebox = async (app) => {
  app.get(
    '/health',
    {
      schema: {
        tags: ['ops'],
        summary: 'Liveness',
        response: { 200: Type.Object({ status: Type.Literal('ok') }), 500: ErrorBodySchema },
      },
    },
    async () => ({ status: 'ok' as const }),
  );
};

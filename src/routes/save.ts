import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { AppDeps } from '../deps.ts';

/** R6 and R7. Empty until task 08 fills it; `routes/index.ts` already registers it. */
export const saveRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async () => {};

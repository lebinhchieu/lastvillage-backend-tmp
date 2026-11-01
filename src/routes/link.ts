import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import type { AppDeps } from '../deps.ts';

/** R4 and R5. Empty until task 09 fills it; `routes/index.ts` already registers it. */
export const linkRoutes: FastifyPluginAsyncTypebox<{ deps: AppDeps }> = async () => {};

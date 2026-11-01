import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.ts';
import { healthRoutes } from './health.ts';
import { timeRoutes } from './time.ts';

/** Registers every route module. Each module builds its own service from `deps`. */
export async function registerRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  await app.register(healthRoutes);
  await app.register(timeRoutes, { deps });
}

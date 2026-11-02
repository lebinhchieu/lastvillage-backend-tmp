import type { FastifyInstance } from 'fastify';
import type { AppDeps } from '../deps.ts';
import { registerAuth } from '../plugins/auth.ts';
import { AuthService } from '../services/authService.ts';
import { accountRoutes } from './account.ts';
import { appleRoutes } from './apple.ts';
import { guestRoutes } from './guests.ts';
import { healthRoutes } from './health.ts';
import { linkRoutes } from './link.ts';
import { profileRoutes } from './profile.ts';
import { saveRoutes } from './save.ts';
import { timeRoutes } from './time.ts';

/** Registers every route module. Each module builds its own service from `deps`. */
export async function registerRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  registerAuth(app, new AuthService(deps.uow, deps.repos.credentials, deps.clock, deps.random));
  await app.register(healthRoutes);
  await app.register(timeRoutes, { deps });
  await app.register(guestRoutes, { deps });
  await app.register(accountRoutes, { deps });
  await app.register(saveRoutes, { deps });
  await app.register(linkRoutes, { deps });
  await app.register(profileRoutes, { deps });
  await app.register(appleRoutes, { deps });
}

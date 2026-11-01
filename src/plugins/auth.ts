import type { FastifyInstance } from 'fastify';
import type { AuthInfo, AuthService } from '../services/authService.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the auth hook on routes with `config: { auth: true }`. Never put it in the logger. */
    auth?: AuthInfo;
  }
  interface FastifyContextConfig {
    auth?: boolean;
  }
}

const BEARER = /^Bearer ([^\s]+)$/i;

/**
 * Routes opt in with `config: { auth: true }`. Runs in `preValidation`, so it sits after the version
 * check and the IP limit (`onRequest`) and before the account limit and body validation (route hooks
 * run after this app-level one). The account id goes on the request only, never into `request.log`.
 */
export function registerAuth(app: FastifyInstance, auth: AuthService): void {
  app.decorateRequest('auth', undefined);
  app.addHook('preValidation', async (request) => {
    if (!request.routeOptions.config.auth) return;
    const match = BEARER.exec(request.headers.authorization ?? '');
    request.auth = await auth.authenticate(match?.[1] ?? null);
  });
}

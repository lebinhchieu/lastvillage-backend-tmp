import type { FastifyInstance } from 'fastify';
import { AppError } from '../domain/errors.ts';
import { compareSemver, parseSemver, type Semver } from '../platform/config.ts';

const EXEMPT_PATHS = ['/health', '/v1/time'];
const EXEMPT_PREFIX = '/docs';

function isExempt(path: string): boolean {
  return EXEMPT_PATHS.includes(path) || path === EXEMPT_PREFIX || path.startsWith(`${EXEMPT_PREFIX}/`);
}

/** S6: missing or unparsable header gives 400, below the minimum gives 426. */
export function registerClientVersionCheck(app: FastifyInstance, minVersion: Semver): void {
  app.addHook('onRequest', async (request) => {
    const path = request.url.split('?')[0] ?? '';
    if (isExempt(path)) return;

    const raw = request.headers['x-client-version'];
    const version = typeof raw === 'string' ? parseSemver(raw) : null;
    if (!version) {
      throw new AppError('invalid_request', 400, 'X-Client-Version header is missing or not MAJOR.MINOR.PATCH');
    }
    if (compareSemver(version, minVersion) < 0) {
      throw new AppError('upgrade_required', 426, 'This client version is no longer supported');
    }
  });
}

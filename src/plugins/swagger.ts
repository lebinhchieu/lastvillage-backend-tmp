import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import type { FastifyInstance } from 'fastify';
import { docsEnabled, type AppConfig } from '../platform/config.ts';

/** S7: OpenAPI from the route schemas at /docs and /docs/json. Off in production unless ENABLE_DOCS. */
export async function registerSwagger(app: FastifyInstance, config: AppConfig): Promise<void> {
  if (!docsEnabled(config)) return;
  await app.register(swagger, {
    openapi: {
      info: { title: 'Last Village API', version: '1.0.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
}

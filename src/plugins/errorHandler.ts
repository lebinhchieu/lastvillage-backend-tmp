import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Type } from 'typebox';
import { AppError, StorageError, type ErrorCode, type ErrorExtra } from '../domain/errors.ts';

/** S1: the one body shape of every non-2xx answer. Optional fields appear only where the contract says. */
export const ErrorBodySchema = Type.Object(
  {
    code: Type.String(),
    message: Type.String(),
    requestId: Type.String(),
    retryAfterSec: Type.Optional(Type.Integer()),
    serverRevision: Type.Optional(Type.Integer()),
    clientSaveVersion: Type.Optional(Type.Integer()),
    blob: Type.Optional(Type.String()),
    updatedAtMs: Type.Optional(Type.Integer()),
  },
);

interface Classified {
  status: number;
  code: ErrorCode;
  message: string;
  extra: ErrorExtra;
  /** Unexpected failure: log the error object (never request headers or body). */
  unexpected: boolean;
}

interface FastifyLikeError {
  statusCode?: number;
  code?: string;
  validation?: unknown;
}

function classify(error: unknown): Classified {
  if (error instanceof AppError) {
    return { status: error.httpStatus, code: error.code, message: error.message, extra: error.extra, unexpected: false };
  }
  if (error instanceof StorageError) {
    return { status: 503, code: 'unavailable', message: 'Storage is not available', extra: {}, unexpected: true };
  }
  const e = (typeof error === 'object' && error !== null ? error : {}) as FastifyLikeError;
  if (e.validation) {
    return { status: 400, code: 'invalid_request', message: 'Request does not match the schema', extra: {}, unexpected: false };
  }
  if (e.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || e.statusCode === 413) {
    return { status: 413, code: 'payload_too_large', message: 'Request body is too large', extra: {}, unexpected: false };
  }
  if (typeof e.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
    return { status: 400, code: 'invalid_request', message: 'Request could not be read', extra: {}, unexpected: false };
  }
  return { status: 500, code: 'internal_error', message: 'Internal server error', extra: {}, unexpected: true };
}

function body(request: FastifyRequest, c: Pick<Classified, 'code' | 'message' | 'extra'>) {
  return { code: c.code, message: c.message, requestId: request.id, ...c.extra };
}

/** The only place an error or a missing route becomes a response. */
export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const c = classify(error);
    if (c.unexpected) request.log.error({ err: error }, 'request failed');
    if (c.code === 'rate_limited' && c.extra.retryAfterSec !== undefined) {
      reply.header('retry-after', c.extra.retryAfterSec);
    }
    return reply.status(c.status).send(body(request, c));
  });

  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send(body(request, { code: 'not_found', message: 'Route not found', extra: {} })),
  );
}

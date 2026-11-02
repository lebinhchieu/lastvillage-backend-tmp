/** Stable machine-read codes from contract S1. */
export type ErrorCode =
  | 'invalid_request'
  | 'unauthorized'
  | 'link_code_invalid'
  | 'apple_token_invalid'
  | 'apple_identity_in_use'
  | 'account_already_linked'
  | 'apple_unavailable'
  | 'not_found'
  | 'revision_conflict'
  | 'payload_too_large'
  | 'upgrade_required'
  | 'rate_limited'
  | 'internal_error'
  | 'unavailable';

/** Extra S1 body fields: retryAfterSec on 429; serverRevision, clientSaveVersion, blob, updatedAtMs on 409. */
export interface ErrorExtra {
  retryAfterSec?: number;
  serverRevision?: number;
  clientSaveVersion?: number;
  blob?: string;
  updatedAtMs?: number;
}

/** A domain error that the error handler turns into the S1 response body. */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly extra: ErrorExtra;

  constructor(code: ErrorCode, httpStatus: number, message: string, extra: ErrorExtra = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.extra = extra;
  }
}

/** The database could not be reached or failed. Mapped to 503 `unavailable`. */
export class StorageError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StorageError';
  }
}

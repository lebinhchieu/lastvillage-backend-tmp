import { StorageError } from '../domain/errors.ts';

/** Runs a synchronous driver call and turns any driver failure into a `StorageError` (mapped to 503). */
export function storage<T>(what: string, fn: () => T): Promise<T> {
  try {
    return Promise.resolve(fn());
  } catch (cause) {
    return Promise.reject(cause instanceof StorageError ? cause : new StorageError(`storage failed: ${what}`, { cause }));
  }
}

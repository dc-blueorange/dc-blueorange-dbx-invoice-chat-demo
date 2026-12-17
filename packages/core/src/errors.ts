/** Thrown when a QuerySpec (or component configuration) is invalid. */
export class QueryValidationError extends Error {
  override readonly name = 'QueryValidationError';
}

/** Thrown when a chat request body is invalid. */
export class ChatValidationError extends Error {
  override readonly name = 'ChatValidationError';
}

/** Thrown by the client when the proxy returns an error or the request fails. */
export class DbxError extends Error {
  override readonly name = 'DbxError';
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name: unknown }).name === 'AbortError'
  );
}

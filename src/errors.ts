import { decodeErrorCode } from './decode.js';
import { isObject, str } from './json.js';
import type { ErrorCode } from './types.js';

/**
 * The one error type the SDK throws for API failures: REST responses, socket `error`
 * frames, and network failures (`unavailable`, status 0).
 */
export class CortadisError extends Error {
  override readonly name = 'CortadisError';
  /** Stable: branch on this. `unknown` for a code newer than this SDK; see `rawCode`. */
  readonly code: ErrorCode;
  /** The code exactly as the server sent it. */
  readonly rawCode: string;
  /** HTTP status; 0 when there was no HTTP response (network, socket). */
  readonly status: number;
  /** Seconds the server asked us to wait (Retry-After), if any. */
  readonly retryAfter: number | undefined;
  /** For a failed socket `send`: its client_id. */
  readonly clientId: string | undefined;

  constructor(init: {
    code: string;
    message: string;
    status: number;
    retryAfter?: number | undefined;
    clientId?: string | undefined;
    cause?: unknown;
  }) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.rawCode = init.code;
    this.code = decodeErrorCode(init.code);
    this.status = init.status;
    this.retryAfter = init.retryAfter;
    this.clientId = init.clientId;
  }

  /** From an error response body `{ error: { code, message } }`, or whatever came back. */
  static fromResponse(status: number, body: unknown, retryAfter?: number): CortadisError {
    const detail = isObject(body) && isObject(body['error']) ? body['error'] : undefined;
    const fallback = status === 429 ? 'rate_limited' : status >= 500 ? 'unavailable' : 'internal';
    return new CortadisError({
      code: str(detail?.['code']) ?? fallback,
      message: str(detail?.['message']) ?? `HTTP ${status}`,
      status,
      retryAfter,
    });
  }
}

/** True for errors worth retrying: rate limits, 5xx and network failures. */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof CortadisError)) return false;
  return error.status === 0 || error.status === 429 || error.status >= 500;
}

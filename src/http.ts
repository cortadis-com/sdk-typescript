// Turning HTTP responses into data or one typed error.

import { CortadisError } from './errors.js';

/** Seconds from a Retry-After header (delta-seconds or an HTTP date). */
export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const at = Date.parse(value);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - now) / 1000);
}

async function failure(response: Response, body: unknown): Promise<CortadisError> {
  let parsed = body;
  if (parsed === undefined) {
    try {
      parsed = await response.clone().json();
    } catch {
      parsed = undefined;
    }
  }
  return CortadisError.fromResponse(response.status, parsed, parseRetryAfter(response.headers.get('retry-after')));
}

/** `{ data, error, response }` from openapi-fetch, as data or a thrown CortadisError. */
export async function ok<T>(result: { data?: T; error?: unknown; response: Response }): Promise<T> {
  if (!result.response.ok || result.error !== undefined) throw await failure(result.response, result.error);
  return result.data as T;
}


/** Any JSON value. Used where the server sends free-form JSON, never `any`. */
export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Throws when a required field is missing or the wrong type. */
export function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new TypeError(`missing or invalid ${what}`);
  return value;
}

/** Narrows `unknown` to JsonValue (anything JSON.parse returns already is one). */
export function asJson(value: unknown): JsonValue {
  return value as JsonValue;
}

/** For `default:` arms of exhaustive switches: fails to compile if a case is missed. */
export function assertNever(value: never, what = 'value'): never {
  throw new TypeError(`unexpected ${what}: ${JSON.stringify(value)}`);
}

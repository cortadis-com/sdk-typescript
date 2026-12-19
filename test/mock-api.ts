// A scripted fetch for REST tests: each route returns queued responses (the last one
// repeats) and every call is recorded.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FetchLike } from '../src/index.js';
import { type JsonObject, type JsonValue, isObject } from '../src/json.js';

export function fixture(name: string): JsonValue {
  return JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures', name), 'utf8')) as JsonValue;
}

/** The first object in a fixture's `key` array, checked at runtime. */
export function firstItem(name: string, key: string): JsonObject {
  const data = fixture(name);
  const list = isObject(data) ? data[key] : undefined;
  const item = Array.isArray(list) ? list[0] : undefined;
  if (!isObject(item)) throw new Error(`fixture ${name} has no ${key}[0] object`);
  return item;
}

export interface Call {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Headers;
  readonly body: JsonValue | undefined;
}

type Reply = { status: number; body?: JsonValue; headers?: Record<string, string> } | Error;

export class MockApi {
  readonly calls: Call[] = [];
  readonly #routes = new Map<string, Reply[]>();

  /** `key` is `METHOD /path`. */
  on(key: string, ...replies: Reply[]): this {
    this.#routes.set(key, replies);
    return this;
  }

  callsTo(key: string): Call[] {
    return this.calls.filter((c) => `${c.method} ${c.path}` === key);
  }

  readonly fetch: FetchLike = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const text = await req.text();
    this.calls.push({
      method: req.method,
      path: url.pathname,
      query: url.searchParams,
      headers: req.headers,
      body: text ? (JSON.parse(text) as JsonValue) : undefined,
    });
    const queue = this.#routes.get(`${req.method} ${url.pathname}`);
    const reply = queue && queue.length > 1 ? queue.shift() : queue?.[0];
    if (!reply) return new Response(JSON.stringify({ error: { code: 'not_found', message: 'no route' } }), { status: 404 });
    if (reply instanceof Error) throw reply;
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'content-type': 'application/json', ...reply.headers },
    });
  };
}

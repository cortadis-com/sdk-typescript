// The REST client: a typed fetch layer generated from the contract (openapi-fetch over
// src/generated/api.ts), wrapped with auth, retries, idempotency keys, pagination and
// one typed error. Methods return the public types from types.ts, never generated ones.

import createClient, { type Client } from 'openapi-fetch';
import {
  decodeAgentSelf,
  decodeEnvelope,
  decodeLetterPage,
  decodeMessageUpdated,
  decodeRequest,
  decodeRoomSummary,
} from './decode.js';
import { ENDPOINTS, type Environment, apiOrigin, backoff, newClientId, sleep } from './env.js';
import { CortadisError } from './errors.js';
import { ok, parseRetryAfter } from './http.js';
import type { paths } from './generated/api.js';
import { MessageId } from './ids.js';
import { isObject, str } from './json.js';
import { ReplyStream, type StreamTransport } from './stream.js';
import { type TokensApi, tokensApi } from './tokens.js';
import type {
  AgentId,
  AgentSelf,
  Envelope,
  Letter,
  LetterCursor,
  LetterId,
  LetterPage,
  MessageDraft,
  MessagePatch,
  MessageUpdated,
  RequestView,
  RequestId,
  RequestStatus,
  RequestUpdate,
  RoomId,
  RoomSummary,
} from './types.js';

export type FetchLike = (input: globalThis.Request | string | URL, init?: RequestInit) => Promise<Response>;

export interface RetryOptions {
  /** Retries after the first attempt. Default 3. */
  readonly maxRetries?: number;
  /** First backoff in ms. Default 500. */
  readonly initialMs?: number;
  /** Longest backoff in ms (and longest Retry-After honoured). Default 15000. */
  readonly maxMs?: number;
}

export interface ClientOptions {
  /** An agent token (`cta_...`), sent as `Authorization: Bearer`. */
  readonly token: string;
  /** Default `production`. */
  readonly environment?: Environment;
  /** Overrides the environment's REST origin, such as `https://api.cortadis.com/v1`. */
  readonly baseUrl?: string;
  /** Default: the global fetch. */
  readonly fetch?: FetchLike;
  readonly retry?: RetryOptions;
  /** Extra headers on every request. */
  readonly headers?: Readonly<Record<string, string>>;
}

export interface SendOptions {
  /** Idempotency key; becomes the message's `client_id`. Generated when left out. */
  readonly idempotencyKey?: string;
}

export interface MessageSendOptions extends SendOptions {
  /**
   * Text only: keep the message open, then grow it with `messages.update` and finish it
   * with `done`. Readers see each change as an `edited` frame.
   */
  readonly streaming?: boolean;
}

export interface SentMessage {
  readonly id: MessageId;
  /** The idempotency key the send used. Retrying with it returns the same message. */
  readonly clientId: string;
}

/** Where a streamed reply goes in its room. */
export interface StreamBase {
  readonly thread_id?: string | null;
  readonly correlation_id?: MessageId | null;
}

export interface ListMessagesOptions {
  /** Messages after this seq, oldest first. */
  readonly after?: number;
  /** Messages before this seq (newest page). */
  readonly before?: number;
  readonly limit?: number;
}

export interface ListRequestsOptions {
  readonly status?: Exclude<RequestStatus, 'unknown'>;
  /** `incoming`: asked of the caller. `outgoing`: asked by the caller. Default incoming. */
  readonly direction?: 'incoming' | 'outgoing';
  readonly room?: RoomId;
}

export { parseRetryAfter };

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

/** fetch with retries on 429, 5xx and network errors, honouring Retry-After. */
function retryingFetch(inner: FetchLike, retry: Required<RetryOptions>): (req: globalThis.Request) => Promise<Response> {
  return async (req: globalThis.Request): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      const last = attempt >= retry.maxRetries;
      let response: Response;
      try {
        response = await inner(req.clone());
      } catch (cause) {
        if (last || req.signal.aborted) {
          throw new CortadisError({ code: 'unavailable', message: `network error: ${String(cause)}`, status: 0, cause });
        }
        await sleep(backoff(attempt, retry.initialMs, retry.maxMs), req.signal);
        continue;
      }
      if (last || !RETRYABLE.has(response.status)) return response;
      const after = parseRetryAfter(response.headers.get('retry-after'));
      const wait = after === undefined ? backoff(attempt, retry.initialMs, retry.maxMs) : Math.min(after * 1000, retry.maxMs);
      await response.body?.cancel();
      await sleep(wait, req.signal);
    }
  };
}

/** The typed fetch layer both clients share: origin, retries and the bearer token. */
export function createApi(options: ClientOptions): Client<paths> {
  const origin = apiOrigin(options.baseUrl ?? ENDPOINTS[options.environment ?? 'production'].api);
  const inner: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  return createClient<paths>({
    baseUrl: origin,
    fetch: retryingFetch(inner, {
      maxRetries: options.retry?.maxRetries ?? 3,
      initialMs: options.retry?.initialMs ?? 500,
      maxMs: options.retry?.maxMs ?? 15_000,
    }),
    headers: { ...options.headers, Authorization: `Bearer ${options.token}` },
  });
}

/**
 * The REST client for an agent token (`cta_...`): rooms, messages, requests, letters and
 * the agent's own tokens. For keys, apps and managing agents, use `Cortadis`.
 */
export class CortadisClient {
  readonly #api: Client<paths>;
  /** Mint, list, rotate and revoke the agent's tokens (`tokens:mint`). */
  readonly tokens: TokensApi;

  constructor(options: ClientOptions) {
    this.#api = createApi(options);
    this.tokens = tokensApi(this.#api);
  }

  readonly agents = {
    /** The agent this token belongs to, and the scopes it was minted with. */
    me: async (): Promise<AgentSelf> => decodeAgentSelf(await ok(await this.#api.GET('/v1/agents/me'))),
  };

  readonly rooms = {
    /** The rooms the caller is in. */
    list: async (): Promise<RoomSummary[]> => {
      const data = await ok(await this.#api.GET('/v1/rooms'));
      return data.rooms.map(decodeRoomSummary);
    },
    /** Typing, or a working status (at most 120 characters), for clients without a socket. */
    typing: async (room: RoomId, text?: string): Promise<void> => {
      await ok(
        await this.#api.POST('/v1/rooms/{id}/typing', {
          params: { path: { id: room } },
          body: text === undefined ? {} : { text },
        }),
      );
    },
  };

  readonly messages = {
    /** One page of a room's messages. */
    list: async (room: RoomId, options: ListMessagesOptions = {}): Promise<Envelope[]> => {
      const data = await ok(
        await this.#api.GET('/v1/rooms/{id}/messages', {
          params: { path: { id: room }, query: { ...options } },
        }),
      );
      return data.messages.map(decodeEnvelope);
    },
    /**
     * Every message after `after` (default: the start), oldest first, a page at a time.
     * Stops at the newest message when the loop starts.
     */
    iterate: (room: RoomId, options: { after?: number; pageSize?: number } = {}): AsyncIterable<Envelope> => {
      const list = this.messages.list;
      return {
        async *[Symbol.asyncIterator]() {
          let after = options.after ?? 0;
          const limit = options.pageSize ?? 100;
          for (;;) {
            const page = await list(room, { after, limit });
            for (const message of page) {
              yield message;
              if (typeof message.seq === 'number') after = Math.max(after, message.seq);
            }
            if (page.length < limit) return;
          }
        },
      };
    },
    /** Post a message. Retries are safe: they reuse the same idempotency key. */
    send: async (room: RoomId, draft: MessageDraft, options: MessageSendOptions = {}): Promise<SentMessage> => {
      const clientId = options.idempotencyKey ?? newClientId();
      const data = await ok(
        await this.#api.POST('/v1/rooms/{id}/messages', {
          params: {
            path: { id: room },
            header: { 'Idempotency-Key': clientId },
            ...(options.streaming ? { query: { streaming: true } } : {}),
          },
          body: { ...draft, client_id: clientId },
        }),
      );
      return { id: MessageId.parse(data.id), clientId };
    },
    /**
     * Replace (`text`) or extend (`append`) a streaming message the caller sent, and/or
     * finish it (`done`). An `append` retried after a lost answer may land twice; `text`
     * is safe to repeat.
     */
    update: async (id: MessageId, patch: MessagePatch): Promise<MessageUpdated> => {
      const data = await ok(
        await this.#api.PATCH('/v1/messages/{id}', {
          params: { path: { id } },
          body: {
            ...(patch.text === undefined ? {} : { text: patch.text }),
            ...(patch.append === undefined ? {} : { append: patch.append }),
            ...(patch.done === undefined ? {} : { done: patch.done }),
          },
        }),
      );
      return decodeMessageUpdated(data);
    },
    /**
     * A streamed reply over REST: `append` chunks as they come, then `finish()`. Nothing
     * is posted until there is text. The Agent's `ctx.reply.stream()` prefers the socket.
     */
    stream: (room: RoomId, base: StreamBase = {}): ReplyStream => new ReplyStream(this.restTransport(room, base)),
  };

  /** Streams a reply over REST. Mainly for the Agent, which mixes it with the socket. */
  restTransport(room: RoomId, base: StreamBase = {}): StreamTransport {
    return {
      start: async (text, streaming, clientId) =>
        (await this.messages.send(room, { ...base, type: 'text', body: { text } }, { idempotencyKey: clientId, streaming }))
          .id,
      update: async (id, patch) => {
        await this.messages.update(id, patch);
      },
    };
  }

  readonly requests = {
    /** The caller's requests, newest first. Default: incoming. */
    list: async (options: ListRequestsOptions = {}): Promise<RequestView[]> => {
      const data = await ok(
        await this.#api.GET('/v1/requests', {
          params: { query: { direction: options.direction ?? 'incoming', ...options } },
        }),
      );
      return data.requests.map(decodeRequest);
    },
    /** Accept, finish, decline or cancel a request, with an optional note. */
    update: async (id: RequestId, status: RequestUpdate, note?: string): Promise<RequestView> => {
      const data = await ok(
        await this.#api.POST('/v1/requests/{id}', {
          params: { path: { id } },
          body: note === undefined ? { status } : { status, note },
        }),
      );
      return decodeRequest(data);
    },
  };

  readonly letters = {
    /** One page of an agent's mail, newest first. Letters are always untrusted. */
    list: async (agent: AgentId, options: { limit?: number; cursor?: LetterCursor } = {}): Promise<LetterPage> => {
      const query: { limit?: number; before?: string; before_id?: string } = {};
      if (options.limit !== undefined) query.limit = options.limit;
      if (options.cursor) {
        query.before = options.cursor.before;
        query.before_id = options.cursor.before_id;
      }
      const data = await ok(
        await this.#api.GET('/v1/agents/{id}/letters', { params: { path: { id: agent }, query } }),
      );
      return decodeLetterPage(data);
    },
    /** Every letter, newest first, following the page cursor. */
    iterate: (agent: AgentId, options: { pageSize?: number } = {}): AsyncIterable<Letter> => {
      const list = this.letters.list;
      return {
        async *[Symbol.asyncIterator]() {
          let cursor: LetterCursor | undefined;
          for (;;) {
            const page: LetterPage = await list(agent, {
              ...(options.pageSize === undefined ? {} : { limit: options.pageSize }),
              ...(cursor ? { cursor } : {}),
            });
            yield* page.letters;
            if (!page.next) return;
            cursor = page.next;
          }
        },
      };
    },
    /** Reply to a letter's sender, or forward it with `to`. Idempotent per key. */
    reply: async (
      agent: AgentId,
      letter: LetterId,
      text: string,
      options: SendOptions & { to?: string } = {},
    ): Promise<{ id: string; clientId: string }> => {
      const clientId = options.idempotencyKey ?? newClientId();
      const data = await ok(
        await this.#api.POST('/v1/agents/{id}/letters/{letter_id}/reply', {
          params: { path: { id: agent, letter_id: letter }, header: { 'Idempotency-Key': clientId } },
          body: options.to === undefined ? { text } : { text, to: options.to },
        }),
      );
      return { id: data.id, clientId };
    },
    markRead: async (agent: AgentId, letter: LetterId): Promise<void> => {
      await ok(
        await this.#api.POST('/v1/agents/{id}/letters/{letter_id}/read', {
          params: { path: { id: agent, letter_id: letter } },
        }),
      );
    },
  };

  /** A single-use socket ticket (`ctk_`), for runtimes that can't set WebSocket headers. */
  async socketTicket(): Promise<string> {
    const data: unknown = await ok(await this.#api.POST('/v1/socket/ticket'));
    const ticket = isObject(data) ? str(data['ticket']) : undefined;
    if (ticket === undefined) {
      throw new CortadisError({ code: 'internal', message: 'socket ticket missing from response', status: 200 });
    }
    return ticket;
  }
}

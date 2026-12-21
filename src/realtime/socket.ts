// The realtime client: one WebSocket for every room the caller subscribes to. Keeps the
// connection alive with a ping every 30 seconds, reconnects with backoff (1s to 15s, as
// the CLI does), and resubscribes each room from the last seq it saw, so nothing is
// missed or delivered twice.

import { ENDPOINTS, type Environment, backoff, newClientId } from '../env.js';
import { CortadisError } from '../errors.js';
import type { MessageId, RoomId } from '../ids.js';
import type { MessageDraft, MessagePatch, MessageUpdated } from '../types.js';
import { type ClientFrame, type ServerFrame, decodeServerFrame } from './frames.js';

/** The part of a WebSocket the SDK uses: the DOM, Node 22+ and the `ws` package all fit. */
export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'error', listener: (ev: unknown) => void): void;
  addEventListener(type: 'message', listener: (ev: { readonly data: unknown }) => void): void;
  addEventListener(type: 'close', listener: (ev: { readonly code: number; readonly reason: string }) => void): void;
}

/** A WebSocket class, such as the global one or `import WebSocket from 'ws'` on Node 20. */
export type WebSocketConstructor = new (url: string, ...rest: never[]) => WebSocketLike;

export type ConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface RealtimeOptions {
  /** An agent token (`cta_...`). */
  readonly token: string;
  readonly environment?: Environment;
  /** Overrides the environment's socket URL. */
  readonly url?: string;
  /** Default: the global WebSocket (Node 22+, browsers). Pass `ws` on Node 20. */
  readonly WebSocket?: WebSocketConstructor;
  /**
   * `header` sends the token as a bearer header (Node, Bun, Deno, `ws`). `ticket` fetches a
   * single-use ticket first and connects with `?ticket=`, for browsers, which can't set
   * headers. Default: `ticket` in a browser, `header` elsewhere.
   */
  readonly auth?: 'header' | 'ticket';
  /** Gets a socket ticket; required for `auth: 'ticket'`. `CortadisClient.socketTicket` fits. */
  readonly ticket?: () => Promise<string>;
  /** Keepalive interval in ms. Default 30000. */
  readonly pingIntervalMs?: number;
  /** Reconnect backoff in ms; `false` turns reconnecting off. Default 1000 to 15000. */
  readonly reconnect?: { readonly initialMs?: number; readonly maxMs?: number } | false;
  /** How long `send` waits for `sent` (including while reconnecting). Default 30000. */
  readonly sendTimeoutMs?: number;
}

type Listener<T> = (value: T) => void;

const OPEN = 1;
/** The server closes a revoked session or token with 4401: reconnecting would not help. */
const CLOSE_UNAUTHENTICATED = 4401;

function isBrowser(): boolean {
  return typeof (globalThis as { document?: unknown }).document !== 'undefined';
}

interface PendingSend {
  readonly resolve: (id: MessageId) => void;
  readonly reject: (error: CortadisError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  /** The frame, re-sent after a reconnect if it was not acknowledged. */
  readonly frame: ClientFrame;
}

interface PendingUpdate {
  readonly resolve: (updated: MessageUpdated) => void;
  readonly reject: (error: CortadisError) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class RealtimeClient {
  readonly #options: RealtimeOptions;
  readonly #url: string;
  readonly #frameListeners = new Set<Listener<ServerFrame>>();
  readonly #stateListeners = new Set<Listener<ConnectionState>>();
  readonly #errorListeners = new Set<Listener<CortadisError>>();
  /** Subscribed rooms and the last seq seen in each (undefined before the first). */
  readonly #rooms = new Map<RoomId, number | undefined>();
  readonly #pending = new Map<string, PendingSend>();
  /** Updates waiting for `updated`, by client_id. Never replayed: an append may have landed. */
  readonly #pendingUpdates = new Map<string, PendingUpdate>();
  #socket: WebSocketLike | undefined;
  #state: ConnectionState = 'idle';
  #ping: ReturnType<typeof setInterval> | undefined;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #attempt = 0;
  #everOpened = false;
  #opened: Promise<void> | undefined;
  #openWaiters: { resolve: () => void; reject: (e: CortadisError) => void }[] = [];

  constructor(options: RealtimeOptions) {
    this.#options = options;
    this.#url = options.url ?? ENDPOINTS[options.environment ?? 'production'].socket;
  }

  get state(): ConnectionState {
    return this.#state;
  }

  /** Every decoded server frame, after the client has updated its seq bookkeeping. */
  onFrame(listener: Listener<ServerFrame>): () => void {
    this.#frameListeners.add(listener);
    return () => this.#frameListeners.delete(listener);
  }

  onState(listener: Listener<ConnectionState>): () => void {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }

  /** Socket `error` frames not tied to a `send`, and connection failures. */
  onError(listener: Listener<CortadisError>): () => void {
    this.#errorListeners.add(listener);
    return () => this.#errorListeners.delete(listener);
  }

  /** The frames as an async iterable, until the client is closed. */
  frames(): AsyncIterable<ServerFrame> {
    return {
      [Symbol.asyncIterator]: () => {
        const queue: ServerFrame[] = [];
        let wake: (() => void) | undefined;
        const offFrame = this.onFrame((f) => {
          queue.push(f);
          wake?.();
        });
        const offState = this.onState((s) => {
          if (s === 'closed') wake?.();
        });
        const done = (): IteratorReturnResult<undefined> => {
          offFrame();
          offState();
          return { done: true, value: undefined };
        };
        return {
          next: async (): Promise<IteratorResult<ServerFrame, undefined>> => {
            for (;;) {
              const frame = queue.shift();
              if (frame) return { done: false, value: frame };
              if (this.#state === 'closed') return done();
              await new Promise<void>((r) => (wake = r));
              wake = undefined;
            }
          },
          return: () => Promise.resolve(done()),
        };
      },
    };
  }

  /** Opens the socket. Resolves once it is open; rejects if the first attempt fails. */
  connect(): Promise<void> {
    if (this.#state === 'open') return Promise.resolve();
    if (this.#opened && (this.#state === 'connecting' || this.#state === 'reconnecting')) return this.#opened;
    this.#opened = new Promise<void>((resolve, reject) => {
      this.#openWaiters.push({ resolve, reject });
    });
    this.#setState('connecting');
    void this.#open();
    return this.#opened;
  }

  /** Closes the socket for good. Pending sends are rejected. */
  close(): void {
    this.#clearTimers();
    this.#setState('closed');
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(1000, 'client closed');
    for (const [, pending] of this.#pending) {
      clearTimeout(pending.timer);
      pending.reject(new CortadisError({ code: 'unavailable', message: 'socket closed', status: 0 }));
    }
    this.#pending.clear();
    this.#rejectUpdates('socket closed');
    this.#rejectWaiters(new CortadisError({ code: 'unavailable', message: 'socket closed', status: 0 }));
  }

  /**
   * Start receiving a room: everything after `after` (default: the last seq this client
   * saw, else the latest page), then live. Remembered across reconnects.
   */
  subscribe(room: RoomId, options: { after?: number } = {}): void {
    const after = options.after ?? this.#rooms.get(room);
    this.#rooms.set(room, after);
    this.#write(after === undefined ? { op: 'subscribe', room } : { op: 'subscribe', room, after });
  }

  unsubscribe(room: RoomId): void {
    this.#rooms.delete(room);
    this.#write({ op: 'unsubscribe', room });
  }

  /** Rooms this client is subscribed to. */
  get rooms(): readonly RoomId[] {
    return [...this.#rooms.keys()];
  }

  /** The last seq seen in a room. */
  lastSeq(room: RoomId): number | undefined {
    return this.#rooms.get(room);
  }

  /**
   * Post a message. Resolves with its id on `sent`; rejects with the server's error.
   * `clientId` is the idempotency key: a resend after a reconnect reuses it.
   */
  send(room: RoomId, draft: MessageDraft, options: { clientId?: string; streaming?: boolean } = {}): Promise<MessageId> {
    const clientId = options.clientId ?? newClientId();
    const frame: ClientFrame = {
      ...draft,
      op: 'send',
      room,
      client_id: clientId,
      ...(options.streaming ? { streaming: true } : {}),
    };
    return new Promise<MessageId>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(clientId);
        reject(new CortadisError({ code: 'unavailable', message: 'send timed out', status: 0, clientId }));
      }, this.#options.sendTimeoutMs ?? 30_000);
      this.#pending.set(clientId, { resolve, reject, timer, frame });
      this.#write(frame);
    });
  }

  /**
   * Replace (`text`) or extend (`append`) a streaming message this caller sent, and/or
   * finish it. Resolves on `updated`. Rejects with `unavailable` when the socket is not
   * open or drops before the answer: an append is never resent, since it may have landed.
   */
  update(id: MessageId, patch: MessagePatch, options: { clientId?: string } = {}): Promise<MessageUpdated> {
    const clientId = options.clientId ?? newClientId();
    if (this.#socket?.readyState !== OPEN) {
      return Promise.reject(new CortadisError({ code: 'unavailable', message: 'socket not open', status: 0, clientId }));
    }
    const frame: ClientFrame = {
      op: 'update',
      id,
      client_id: clientId,
      ...(patch.text === undefined ? {} : { text: patch.text }),
      ...(patch.append === undefined ? {} : { append: patch.append }),
      ...(patch.done === undefined ? {} : { done: patch.done }),
    };
    return new Promise<MessageUpdated>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pendingUpdates.delete(clientId);
        reject(new CortadisError({ code: 'unavailable', message: 'update timed out', status: 0, clientId }));
      }, this.#options.sendTimeoutMs ?? 30_000);
      this.#pendingUpdates.set(clientId, { resolve, reject, timer });
      this.#write(frame);
    });
  }

  /** Typing, or a working status (at most 120 characters). Subscribe to the room first. */
  typing(room: RoomId, text?: string): void {
    this.#write(text === undefined ? { op: 'typing', room } : { op: 'typing', room, text: text.slice(0, 120) });
  }

  /** Mark a room read up to `seq`. */
  ack(room: RoomId, seq: number): void {
    this.#write({ op: 'ack', room, seq });
  }

  #write(frame: ClientFrame): void {
    // Frames written while offline are dropped: subscriptions and pending sends are
    // replayed on reconnect, and typing or acks are not worth replaying.
    if (this.#socket?.readyState === OPEN) this.#socket.send(JSON.stringify(frame));
  }

  #setState(state: ConnectionState): void {
    if (this.#state === state) return;
    this.#state = state;
    for (const l of this.#stateListeners) l(state);
  }

  #emitError(error: CortadisError): void {
    for (const l of this.#errorListeners) l(error);
  }

  #rejectWaiters(error: CortadisError): void {
    const waiters = this.#openWaiters;
    this.#openWaiters = [];
    for (const w of waiters) w.reject(error);
  }

  #rejectUpdates(message: string): void {
    for (const [clientId, pending] of this.#pendingUpdates) {
      clearTimeout(pending.timer);
      pending.reject(new CortadisError({ code: 'unavailable', message, status: 0, clientId }));
    }
    this.#pendingUpdates.clear();
  }

  #clearTimers(): void {
    if (this.#ping) clearInterval(this.#ping);
    if (this.#retry) clearTimeout(this.#retry);
    this.#ping = undefined;
    this.#retry = undefined;
  }

  async #open(): Promise<void> {
    const Ctor = this.#options.WebSocket ?? (globalThis as { WebSocket?: WebSocketConstructor }).WebSocket;
    if (!Ctor) {
      this.#fail(
        new CortadisError({
          code: 'invalid',
          message: 'no global WebSocket: on Node 20 pass `WebSocket` from the ws package',
          status: 0,
        }),
      );
      return;
    }
    let socket: WebSocketLike;
    try {
      const mode = this.#options.auth ?? (isBrowser() ? 'ticket' : 'header');
      if (mode === 'ticket') {
        if (!this.#options.ticket) throw new CortadisError({ code: 'invalid', message: 'auth "ticket" needs a ticket()', status: 0 });
        const url = new URL(this.#url);
        url.searchParams.set('ticket', await this.#options.ticket());
        socket = new Ctor(url.toString());
      } else {
        const WithHeaders = Ctor as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocketLike;
        socket = new WithHeaders(this.#url, { headers: { Authorization: `Bearer ${this.#options.token}` } });
      }
    } catch (cause) {
      const error =
        cause instanceof CortadisError
          ? cause
          : new CortadisError({ code: 'unavailable', message: `connecting: ${String(cause)}`, status: 0, cause });
      this.#onDrop(error, error.code !== 'unavailable' || !this.#everOpened);
      return;
    }
    if (this.#state === 'closed') {
      socket.close(1000, 'client closed');
      return;
    }
    this.#socket = socket;
    let opened = false;
    socket.addEventListener('open', () => {
      if (this.#socket !== socket) return;
      opened = true;
      this.#everOpened = true;
      this.#attempt = 0;
      this.#setState('open');
      this.#startPing(socket);
      // Resume each room from the last seq seen, then replay unacknowledged sends.
      for (const [room, after] of this.#rooms) {
        socket.send(JSON.stringify(after === undefined ? { op: 'subscribe', room } : { op: 'subscribe', room, after }));
      }
      for (const [, pending] of this.#pending) socket.send(JSON.stringify(pending.frame));
      const waiters = this.#openWaiters;
      this.#openWaiters = [];
      for (const w of waiters) w.resolve();
    });
    socket.addEventListener('message', (ev) => {
      if (this.#socket !== socket || typeof ev.data !== 'string') return;
      this.#onText(ev.data);
    });
    socket.addEventListener('close', (ev) => {
      if (this.#socket !== socket) return;
      this.#socket = undefined;
      const fatal = ev.code === CLOSE_UNAUTHENTICATED;
      const error = new CortadisError({
        code: fatal ? 'unauthenticated' : 'unavailable',
        message: `socket closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ''})`,
        status: 0,
      });
      // A first connect that never opened fails `connect()` instead of retrying forever.
      this.#onDrop(error, fatal || (!opened && !this.#everOpened));
    });
    socket.addEventListener('error', () => {
      // A close event follows; it decides whether to reconnect.
    });
  }

  #startPing(socket: WebSocketLike): void {
    if (this.#ping) clearInterval(this.#ping);
    this.#ping = setInterval(() => {
      if (socket.readyState === OPEN) socket.send(JSON.stringify({ op: 'ping' }));
    }, this.#options.pingIntervalMs ?? 30_000);
  }

  #fail(error: CortadisError): void {
    this.#emitError(error);
    this.#rejectWaiters(error);
    this.close();
  }

  /** The connection dropped or never opened: reconnect with backoff unless fatal. */
  #onDrop(error: CortadisError, fatal: boolean): void {
    if (this.#ping) clearInterval(this.#ping);
    this.#ping = undefined;
    this.#rejectUpdates('socket dropped');
    if (this.#state === 'closed') return;
    const reconnect = this.#options.reconnect;
    if (fatal || reconnect === false) {
      this.#fail(error);
      return;
    }
    this.#emitError(error);
    this.#setState('reconnecting');
    const wait = backoff(this.#attempt++, reconnect?.initialMs ?? 1000, reconnect?.maxMs ?? 15_000);
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      void this.#open();
    }, wait);
  }

  #onText(text: string): void {
    let frame: ServerFrame;
    try {
      frame = decodeServerFrame(JSON.parse(text) as unknown);
    } catch (cause) {
      this.#emitError(new CortadisError({ code: 'internal', message: `bad frame: ${String(cause)}`, status: 0, cause }));
      return;
    }
    switch (frame.op) {
      case 'event': {
        const { room, seq } = frame.message;
        if (typeof seq === 'number') {
          const last = this.#rooms.get(room);
          // Already delivered (a resubscribe overlapping what we had): skip it.
          if (last !== undefined && seq <= last) return;
          if (this.#rooms.has(room)) this.#rooms.set(room, seq);
        }
        break;
      }
      case 'subscribed': {
        const last = this.#rooms.get(frame.room);
        if (this.#rooms.has(frame.room)) this.#rooms.set(frame.room, Math.max(last ?? frame.seq, frame.seq));
        break;
      }
      case 'unsubscribed':
        this.#rooms.delete(frame.room);
        break;
      case 'sent': {
        const pending = frame.client_id === null ? undefined : this.#pending.get(frame.client_id);
        if (pending && frame.client_id !== null) {
          clearTimeout(pending.timer);
          this.#pending.delete(frame.client_id);
          pending.resolve(frame.id);
        }
        break;
      }
      case 'updated': {
        const pending = frame.client_id === null ? undefined : this.#pendingUpdates.get(frame.client_id);
        if (pending && frame.client_id !== null) {
          clearTimeout(pending.timer);
          this.#pendingUpdates.delete(frame.client_id);
          pending.resolve({ id: frame.id, streaming: frame.streaming });
        }
        break;
      }
      case 'error': {
        const error = new CortadisError({
          code: frame.raw_code,
          message: frame.message,
          status: 0,
          clientId: frame.client_id,
        });
        const pending = frame.client_id === undefined ? undefined : this.#pending.get(frame.client_id);
        const update = frame.client_id === undefined ? undefined : this.#pendingUpdates.get(frame.client_id);
        if (pending && frame.client_id !== undefined) {
          clearTimeout(pending.timer);
          this.#pending.delete(frame.client_id);
          pending.reject(error);
        } else if (update && frame.client_id !== undefined) {
          clearTimeout(update.timer);
          this.#pendingUpdates.delete(frame.client_id);
          update.reject(error);
        } else {
          this.#emitError(error);
        }
        break;
      }
      case 'edited':
      case 'request':
      case 'letter':
      case 'state':
      case 'typing':
      case 'inbox':
      case 'pong':
      case 'unknown':
        break;
    }
    for (const l of this.#frameListeners) l(frame);
  }
}

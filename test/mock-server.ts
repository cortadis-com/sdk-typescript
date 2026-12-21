// A mock of the Cortadis socket for tests: records frames, answers ping and subscribe,
// and lets a test push frames or drop connections.

import type { AddressInfo } from 'node:net';
import { type WebSocket, WebSocketServer } from 'ws';
import type { JsonObject } from '../src/json.js';

export interface Connection {
  readonly socket: WebSocket;
  readonly authorization: string | undefined;
  readonly url: string;
  readonly frames: JsonObject[];
}

export class MockSocketServer {
  readonly connections: Connection[] = [];
  readonly #server: WebSocketServer;
  readonly #waiters: (() => void)[] = [];
  /** Messages per room, replayed after `subscribe.after`. */
  readonly history = new Map<string, JsonObject[]>();
  /** Reply to `send` frames with `sent` (default) or an error. */
  sendReply: (frame: JsonObject) => JsonObject = (frame) => ({
    op: 'sent',
    client_id: frame['client_id'] ?? null,
    id: 'msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X',
  });
  /** Refuse upgrades with this close code right after connecting. */
  closeOnConnect: number | undefined;

  private constructor(server: WebSocketServer) {
    this.#server = server;
    server.on('connection', (socket, req) => {
      const conn: Connection = {
        socket,
        authorization: req.headers.authorization,
        url: req.url ?? '',
        frames: [],
      };
      this.connections.push(conn);
      if (this.closeOnConnect !== undefined) {
        socket.close(this.closeOnConnect, 'refused');
        return;
      }
      socket.on('message', (data) => {
        const frame = JSON.parse(String(data)) as JsonObject;
        conn.frames.push(frame);
        this.#respond(conn, frame);
        this.#wake();
      });
      this.#wake();
    });
  }

  static async start(): Promise<MockSocketServer> {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    return new MockSocketServer(server);
  }

  get url(): string {
    const { port } = this.#server.address() as AddressInfo;
    return `ws://127.0.0.1:${port}/v1/socket`;
  }

  get last(): Connection {
    const conn = this.connections.at(-1);
    if (!conn) throw new Error('no connection');
    return conn;
  }

  allFrames(): JsonObject[] {
    return this.connections.flatMap((c) => c.frames);
  }

  push(frame: JsonObject, conn: Connection = this.last): void {
    conn.socket.send(JSON.stringify(frame));
  }

  /** Waits until `check` holds, re-checking on every frame and connection. */
  async until(check: () => boolean, timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('timed out waiting for the mock server');
      await new Promise<void>((resolve) => {
        this.#waiters.push(resolve);
        setTimeout(resolve, 20);
      });
    }
  }

  async close(): Promise<void> {
    for (const c of this.connections) c.socket.terminate();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  #wake(): void {
    for (const w of this.#waiters.splice(0)) w();
  }

  #respond(conn: Connection, frame: JsonObject): void {
    const send = (f: JsonObject): void => conn.socket.send(JSON.stringify(f));
    switch (frame['op']) {
      case 'ping':
        send({ op: 'pong' });
        break;
      case 'subscribe': {
        const room = String(frame['room']);
        const after = typeof frame['after'] === 'number' ? frame['after'] : undefined;
        const messages = this.history.get(room) ?? [];
        const replay = messages.filter((m) => after === undefined || (typeof m['seq'] === 'number' && m['seq'] > after));
        for (const m of replay) send({ op: 'event', message: m });
        const lastSeq = messages.reduce((n, m) => (typeof m['seq'] === 'number' ? Math.max(n, m['seq']) : n), 0);
        send({ op: 'subscribed', room, seq: lastSeq });
        break;
      }
      case 'send':
        send(this.sendReply(frame));
        break;
      case 'update':
        send({ op: 'updated', client_id: frame['client_id'] ?? null, id: frame['id'] ?? null, streaming: frame['done'] !== true });
        break;
      default:
        break;
    }
  }
}

let counter = 0;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A fresh valid-looking ID with this prefix. */
export function fakeId(prefix: string): string {
  counter++;
  const tail = counter.toString(32).toUpperCase().split('').map((c) => CROCKFORD[parseInt(c, 32)] ?? '0').join('');
  return prefix + tail.padStart(26, '0');
}

export const ROOM = 'room_01JF8Z7K2C3D4E5F6G7H8J9K0M';
export const PERSON = 'usr_01JF8Z5A1B2C3D4E5F6G7H8J9K';
export const AGENT = 'ag_01JF8Z5A1B2C3D4E5F6G7H8J9Z';

export function textMessage(seq: number, text: string, extra: JsonObject = {}): JsonObject {
  return {
    v: 1,
    id: fakeId('msg_'),
    room: ROOM,
    from: PERSON,
    from_handle: '@ada',
    type: 'text',
    trust: 'connected',
    seq,
    at: new Date().toISOString(),
    summary: text,
    body: { text },
    ...extra,
  };
}

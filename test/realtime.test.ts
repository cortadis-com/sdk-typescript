import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { CortadisError, RealtimeClient, RoomId, type ServerFrame } from '../src/index.js';
import { MockSocketServer, ROOM, textMessage } from './mock-server.js';

const room = RoomId.parse(ROOM);
let server: MockSocketServer;
let client: RealtimeClient | undefined;

function connect(options: Partial<ConstructorParameters<typeof RealtimeClient>[0]> = {}): RealtimeClient {
  client = new RealtimeClient({
    token: 'cta_test',
    url: server.url,
    WebSocket,
    reconnect: { initialMs: 10, maxMs: 40 },
    ...options,
  });
  return client;
}

beforeEach(async () => {
  server = await MockSocketServer.start();
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await server.close();
});

describe('RealtimeClient', () => {
  it('authenticates with a bearer header', async () => {
    await connect().connect();
    await server.until(() => server.connections.length === 1);
    expect(server.last.authorization).toBe('Bearer cta_test');
  });

  it.skipIf(typeof globalThis.WebSocket === 'undefined')('works with the global WebSocket too', async () => {
    await connect({ WebSocket: undefined as never }).connect();
    await server.until(() => server.connections.length === 1);
    expect(server.last.authorization).toBe('Bearer cta_test');
  });

  it('connects with a ticket when asked', async () => {
    await connect({ auth: 'ticket', ticket: () => Promise.resolve('ctk_abc') }).connect();
    await server.until(() => server.connections.length === 1);
    expect(server.last.url).toContain('ticket=ctk_abc');
    expect(server.last.authorization).toBeUndefined();
  });

  it('subscribes, receives events in order and tracks the last seq', async () => {
    server.history.set(ROOM, [textMessage(1, 'one'), textMessage(2, 'two')]);
    const c = connect();
    const frames: ServerFrame[] = [];
    c.onFrame((f) => frames.push(f));
    await c.connect();
    c.subscribe(room);
    await server.until(() => frames.some((f) => f.op === 'subscribed'));
    expect(frames.map((f) => f.op)).toEqual(['event', 'event', 'subscribed']);
    expect(c.lastSeq(room)).toBe(2);
    expect(server.last.frames[0]).toEqual({ op: 'subscribe', room: ROOM });
  });

  it('skips a duplicate event', async () => {
    const c = connect();
    const seqs: number[] = [];
    c.onFrame((f) => {
      if (f.op === 'event') seqs.push(f.message.seq ?? -1);
    });
    await c.connect();
    c.subscribe(room);
    await server.until(() => c.lastSeq(room) !== undefined);
    server.push({ op: 'event', message: textMessage(5, 'five') });
    server.push({ op: 'event', message: textMessage(5, 'five again') });
    server.push({ op: 'event', message: textMessage(6, 'six') });
    await server.until(() => seqs.length >= 2 && c.lastSeq(room) === 6);
    expect(seqs).toEqual([5, 6]);
  });

  it('pings on its interval', async () => {
    const c = connect({ pingIntervalMs: 20 });
    const ops: string[] = [];
    c.onFrame((f) => ops.push(f.op));
    await c.connect();
    await server.until(() => ops.includes('pong'));
    expect(server.last.frames.some((f) => f['op'] === 'ping')).toBe(true);
  });

  it('reconnects and resubscribes from the last seq', async () => {
    server.history.set(ROOM, [textMessage(1, 'one'), textMessage(2, 'two')]);
    const c = connect();
    const states: string[] = [];
    c.onState((s) => states.push(s));
    c.onError(() => undefined);
    await c.connect();
    c.subscribe(room);
    await server.until(() => c.lastSeq(room) === 2);

    server.history.set(ROOM, [textMessage(1, 'one'), textMessage(2, 'two'), textMessage(3, 'three')]);
    server.last.socket.close(1013, 'too slow');
    await server.until(() => server.connections.length === 2 && c.lastSeq(room) === 3);
    expect(server.last.frames[0]).toEqual({ op: 'subscribe', room: ROOM, after: 2 });
    expect(states).toContain('reconnecting');
    expect(c.state).toBe('open');
  });

  it('stops for good on 4401', async () => {
    const c = connect();
    const errors: CortadisError[] = [];
    c.onError((e) => errors.push(e));
    await c.connect();
    server.last.socket.close(4401, 'revoked');
    await server.until(() => c.state === 'closed');
    expect(errors[0]?.code).toBe('unauthenticated');
    await new Promise((r) => setTimeout(r, 60));
    expect(server.connections).toHaveLength(1);
  });

  it('resolves a send on sent and rejects it on a matching error', async () => {
    const c = connect();
    await c.connect();
    const id = await c.send(room, { type: 'text', body: { text: 'hi' } }, { clientId: 'k1' });
    expect(id).toBe('msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X');
    expect(server.last.frames.at(-1)).toEqual({ op: 'send', room: ROOM, client_id: 'k1', type: 'text', body: { text: 'hi' } });

    server.sendReply = (frame) => ({ op: 'error', code: 'forbidden', message: 'nope', op_ref: 'send', client_id: frame['client_id'] ?? null });
    const error = await c.send(room, { type: 'text', body: { text: 'no' } }, { clientId: 'k2' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CortadisError);
    expect(error).toMatchObject({ code: 'forbidden', clientId: 'k2' });
  });

  it('sends typing, ack and unsubscribe frames', async () => {
    const c = connect();
    await c.connect();
    c.subscribe(room);
    c.typing(room, 'x'.repeat(200));
    c.ack(room, 9);
    c.unsubscribe(room);
    await server.until(() => server.last.frames.length >= 4);
    const [, typing, ack, unsub] = server.last.frames;
    expect(typing).toEqual({ op: 'typing', room: ROOM, text: 'x'.repeat(120) });
    expect(ack).toEqual({ op: 'ack', room: ROOM, seq: 9 });
    expect(unsub).toEqual({ op: 'unsubscribe', room: ROOM });
    expect(c.rooms).toEqual([]);
  });

  it('rejects connect when the first attempt fails', async () => {
    const url = server.url;
    await server.close();
    const c = new RealtimeClient({ token: 't', url, WebSocket });
    client = c;
    c.onError(() => undefined);
    await expect(c.connect()).rejects.toBeInstanceOf(CortadisError);
    server = await MockSocketServer.start();
  });

  it('iterates frames until closed', async () => {
    const c = connect();
    await c.connect();
    const seen: string[] = [];
    const done = (async () => {
      for await (const f of c.frames()) seen.push(f.op);
    })();
    server.push({ op: 'inbox', needs_you: 1, rooms: [{ id: ROOM, name: 'eng', unread: 2 }] });
    server.push({ op: 'presence' });
    await server.until(() => seen.length === 2);
    c.close();
    await done;
    expect(seen).toEqual(['inbox', 'unknown']);
  });
});

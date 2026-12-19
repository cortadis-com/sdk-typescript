import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Agent, AgentId, RoomId, type Envelope, type Letter, type RequestView } from '../src/index.js';
import { MockApi, firstItem, fixture } from './mock-api.js';
import { AGENT, MockSocketServer, ROOM, textMessage } from './mock-server.js';

let server: MockSocketServer;
let api: MockApi;
let agent: Agent | undefined;

const SEND = `POST /v1/rooms/${ROOM}/messages`;

function makeAgent(extra: { pollIntervalMs?: number } = {}): Agent {
  agent = new Agent({
    token: 'cta_test',
    agentId: AgentId.parse(AGENT),
    baseUrl: 'https://api.example.test',
    socketUrl: server.url,
    WebSocket,
    fetch: api.fetch,
    retry: { maxRetries: 0 },
    typingIntervalMs: 20,
    pollIntervalMs: extra.pollIntervalMs ?? 30,
  });
  agent.onError(() => undefined);
  return agent;
}

beforeEach(async () => {
  server = await MockSocketServer.start();
  api = new MockApi()
    .on('GET /v1/rooms', { status: 200, body: fixture('rooms.json') })
    .on(SEND, { status: 202, body: { id: 'msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X' } });
});

afterEach(async () => {
  await agent?.stop();
  agent = undefined;
  await server.close();
});

describe('Agent', () => {
  it('echoes new messages, skipping history and its own messages', async () => {
    server.history.set(ROOM, [textMessage(1, 'old', { at: '2020-01-01T00:00:00Z' })]);
    const seen: Envelope[] = [];
    const a = makeAgent().onMessage(async (msg, ctx) => {
      seen.push(msg);
      if (msg.type === 'text') await ctx.reply(`echo: ${msg.body.text}`);
    });
    await a.start();
    await server.until(() => server.allFrames().some((f) => f['op'] === 'subscribe'));
    await server.until(() => a.realtime.lastSeq(RoomId.parse(ROOM)) === 1);

    server.push({ op: 'event', message: textMessage(2, 'mine', { from: AGENT }) });
    server.push({ op: 'event', message: textMessage(3, 'hello', { thread_id: 't_1', trust: 'untrusted' }) });
    await server.until(() => api.callsTo(SEND).length === 1);

    expect(seen.map((m) => m.seq)).toEqual([3]);
    expect(seen[0]?.trust).toBe('untrusted');
    const body = api.callsTo(SEND)[0]?.body;
    expect(body).toMatchObject({ type: 'text', body: { text: 'echo: hello' }, thread_id: 't_1', correlation_id: seen[0]?.id });
    expect(api.callsTo(SEND)[0]?.headers.get('idempotency-key')).toBeTruthy();
    await server.until(() => server.allFrames().some((f) => f['op'] === 'ack' && f['seq'] === 3));
  });

  it('shows typing, with a status, while a handler runs', async () => {
    let release: () => void = () => undefined;
    const a = makeAgent().onMessage(async (_msg, ctx) => {
      ctx.status('Reading the logs');
      await new Promise<void>((r) => (release = r));
    });
    await a.start();
    await server.until(() => server.allFrames().some((f) => f['op'] === 'subscribe'));
    server.push({ op: 'event', message: textMessage(1, 'go') });
    await server.until(
      () => server.allFrames().filter((f) => f['op'] === 'typing' && f['text'] === 'Reading the logs').length >= 2,
    );
    release();
  });

  it('gathers a streamed reply into one message', async () => {
    const a = makeAgent().onMessage(async (_msg, ctx) => {
      async function* chunks(): AsyncGenerator<string> {
        await Promise.resolve();
        yield 'part one, ';
        yield 'part two';
      }
      await ctx.reply(chunks());
    });
    await a.start();
    await server.until(() => server.allFrames().some((f) => f['op'] === 'subscribe'));
    server.push({ op: 'event', message: textMessage(1, 'go') });
    await server.until(() => api.callsTo(SEND).length === 1);
    expect(api.callsTo(SEND)[0]?.body).toMatchObject({ body: { text: 'part one, part two' } });
  });

  it('handles each open request once and can mark it done', async () => {
    const request = firstItem('requests.json', 'requests');
    api
      .on('GET /v1/requests', { status: 200, body: { requests: [request] } })
      .on('POST /v1/requests/req_01JF8ZB1C2D3E4F5G6H7J8K9M0', { status: 200, body: { ...request, status: 'done' } });
    const seen: RequestView[] = [];
    const a = makeAgent().onRequest(async (req, ctx) => {
      seen.push(req);
      await ctx.done('summarised');
    });
    await a.start();
    await server.until(() => api.callsTo('GET /v1/requests').length >= 3);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.trust).toBe('untrusted');
    expect(api.callsTo('POST /v1/requests/req_01JF8ZB1C2D3E4F5G6H7J8K9M0')[0]?.body).toEqual({ status: 'done', note: 'summarised' });
  });

  it('hands new incoming letters to onLetter, as untrusted', async () => {
    api
      .on(`GET /v1/agents/${AGENT}/letters`, { status: 200, body: fixture('letters-page1.json') })
      .on(`POST /v1/agents/${AGENT}/letters/mail_01JF8ZB1C2D3E4F5G6H7J8K9M2/reply`, {
        status: 200,
        body: { id: 'out_1', provider_id: 'p_1' },
      });
    const seen: Letter[] = [];
    const a = makeAgent().onLetter(async (letter, ctx) => {
      seen.push(letter);
      await ctx.reply('Thanks, got it.');
    });
    await a.start();
    await server.until(() => api.callsTo(`GET /v1/agents/${AGENT}/letters`).length >= 2);
    expect(seen.map((l) => l.subject)).toEqual(['Hi']);
    expect(seen[0]?.trust).toBe('untrusted');
    const reply = api.callsTo(`POST /v1/agents/${AGENT}/letters/mail_01JF8ZB1C2D3E4F5G6H7J8K9M2/reply`)[0];
    expect(reply?.body).toEqual({ text: 'Thanks, got it.' });
  });

  it('waits for running handlers on stop, then closes', async () => {
    let finished = false;
    let started = false;
    let abortedSeen = false;
    const a = makeAgent().onMessage(async (_msg, ctx) => {
      started = true;
      await new Promise((r) => setTimeout(r, 50));
      abortedSeen = ctx.signal.aborted;
      finished = true;
    });
    await a.start();
    await server.until(() => server.allFrames().some((f) => f['op'] === 'subscribe'));
    server.push({ op: 'event', message: textMessage(1, 'go') });
    await server.until(() => started);
    await a.stop();
    expect(finished).toBe(true);
    expect(abortedSeen).toBe(true);
    expect(a.realtime.state).toBe('closed');
  });

  it('subscribes to rooms it joins later, from the inbox badges', async () => {
    const a = makeAgent();
    await a.start();
    await server.until(() => server.allFrames().some((f) => f['op'] === 'subscribe'));
    const other = 'room_01JF8Z7K2C3D4E5F6G7H8J9K0N';
    server.push({ op: 'inbox', needs_you: 0, rooms: [{ id: other, name: 'new', unread: 1 }] });
    await server.until(() => server.allFrames().some((f) => f['op'] === 'subscribe' && f['room'] === other));
  });
});

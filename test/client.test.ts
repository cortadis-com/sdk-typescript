import { describe, expect, it } from 'vitest';
import { CortadisClient, CortadisError, MessageId, RoomId, parseRetryAfter } from '../src/index.js';
import { AgentId } from '../src/ids.js';
import { MockApi, firstItem, fixture } from './mock-api.js';
import { AGENT, ROOM } from './mock-server.js';

const room = RoomId.parse(ROOM);
const agent = AgentId.parse(AGENT);

function client(api: MockApi): CortadisClient {
  return new CortadisClient({
    token: 'cta_test',
    baseUrl: 'https://api.example.test/v1',
    fetch: api.fetch,
    retry: { maxRetries: 3, initialMs: 1, maxMs: 20 },
  });
}

describe('CortadisClient', () => {
  it('sends the bearer token and decodes rooms', async () => {
    const api = new MockApi().on('GET /v1/rooms', { status: 200, body: fixture('rooms.json') });
    const rooms = await client(api).rooms.list();
    expect(rooms).toEqual([{ id: ROOM, name: 'eng', topic: 'builds', owner_handle: '@ada', personal: false, unread: 3 }]);
    expect(api.calls[0]?.headers.get('authorization')).toBe('Bearer cta_test');
  });

  it('retries 503 and 429, honouring Retry-After', async () => {
    const api = new MockApi().on(
      'GET /v1/rooms',
      { status: 503, body: { error: { code: 'unavailable', message: 'down' } } },
      { status: 429, body: { error: { code: 'rate_limited', message: 'slow down' } }, headers: { 'retry-after': '0' } },
      { status: 200, body: fixture('rooms.json') },
    );
    const rooms = await client(api).rooms.list();
    expect(rooms).toHaveLength(1);
    expect(api.calls).toHaveLength(3);
  });

  it('retries network errors, then gives up with a typed error', async () => {
    const api = new MockApi().on('GET /v1/rooms', new TypeError('fetch failed'));
    const error = await client(api).rooms.list().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CortadisError);
    expect(error).toMatchObject({ code: 'unavailable', status: 0 });
    expect(api.calls).toHaveLength(4);
  });

  it('throws the API error without retrying a 4xx', async () => {
    const api = new MockApi().on('GET /v1/rooms', {
      status: 403,
      body: { error: { code: 'forbidden', message: 'missing scope rooms:read' } },
    });
    const error = await client(api).rooms.list().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'forbidden', rawCode: 'forbidden', status: 403, message: 'missing scope rooms:read' });
    expect(api.calls).toHaveLength(1);
  });

  it('maps an unknown error code to unknown and keeps the raw one', async () => {
    const api = new MockApi().on('GET /v1/rooms', { status: 418, body: { error: { code: 'teapot', message: 'no' } } });
    const error = await client(api).rooms.list().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'unknown', rawCode: 'teapot', status: 418 });
  });

  it('sends messages with one idempotency key across retries', async () => {
    const api = new MockApi().on(
      'POST /v1/rooms/' + ROOM + '/messages',
      { status: 502 },
      { status: 202, body: { id: 'msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X' } },
    );
    const sent = await client(api).messages.send(room, { type: 'text', body: { text: 'hi' } });
    expect(sent.id).toBe(MessageId.parse('msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X'));
    const keys = api.calls.map((c) => c.headers.get('idempotency-key'));
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(sent.clientId);
    expect(keys[1]).toBe(sent.clientId);
    expect(api.calls[0]?.body).toEqual({ type: 'text', body: { text: 'hi' }, client_id: sent.clientId });
  });

  it('pages through messages by seq', async () => {
    const api = new MockApi().on(
      'GET /v1/rooms/' + ROOM + '/messages',
      { status: 200, body: fixture('messages-page1.json') },
      { status: 200, body: fixture('messages-page2.json') },
    );
    const seen: number[] = [];
    for await (const m of client(api).messages.iterate(room, { pageSize: 2 })) seen.push(m.seq ?? -1);
    expect(seen).toEqual([1, 2, 3]);
    expect(api.calls.map((c) => c.query.get('after'))).toEqual(['0', '2']);
  });

  it('pages through letters by cursor, always untrusted', async () => {
    const api = new MockApi().on(
      'GET /v1/agents/' + AGENT + '/letters',
      { status: 200, body: fixture('letters-page1.json') },
      { status: 200, body: fixture('letters-page2.json') },
    );
    const letters = [];
    for await (const l of client(api).letters.iterate(agent)) letters.push(l);
    expect(letters.map((l) => l.subject)).toEqual(['Hi', 'Re: Hi', 'Old']);
    expect(letters.every((l) => l.trust === 'untrusted')).toBe(true);
    expect(api.calls[1]?.query.get('before_id')).toBe('mail_01JF8ZB1C2D3E4F5G6H7J8K9M1');
  });

  it('lists and updates requests', async () => {
    const api = new MockApi()
      .on('GET /v1/requests', { status: 200, body: fixture('requests.json') })
      .on('POST /v1/requests/req_01JF8ZB1C2D3E4F5G6H7J8K9M0', {
        status: 200,
        body: { ...firstItem('requests.json', 'requests'), status: 'done' },
      });
    const c = client(api);
    const [request] = await c.requests.list({ status: 'open' });
    expect(request?.trust).toBe('untrusted');
    expect(api.calls[0]?.query.get('direction')).toBe('incoming');
    if (!request) throw new Error('no request');
    const done = await c.requests.update(request.id, 'done', 'summarised');
    expect(done.status).toBe('done');
    expect(api.calls[1]?.body).toEqual({ status: 'done', note: 'summarised' });
  });

  it('parses Retry-After as seconds or a date', () => {
    expect(parseRetryAfter('3')).toBe(3);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6);
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

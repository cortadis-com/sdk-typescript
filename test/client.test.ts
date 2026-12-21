import { describe, expect, it } from 'vitest';
import { ApiKeyId, AppId, Cortadis, CortadisClient, CortadisError, MessageId, RoomId, TokenId, parseRetryAfter } from '../src/index.js';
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

describe('streaming over REST', () => {
  const ID = 'msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X';
  const SEND = 'POST /v1/rooms/' + ROOM + '/messages';
  const PATCH = 'PATCH /v1/messages/' + ID;

  it('starts with ?streaming=true, appends, then finishes', async () => {
    const api = new MockApi()
      .on(SEND, { status: 202, body: { id: ID } })
      .on(PATCH, { status: 202, body: { id: ID, streaming: true } });
    const s = client(api).messages.stream(room, { thread_id: 't_1' });
    await s.append('');
    expect(api.calls).toHaveLength(0);
    await s.append('one');
    await s.append(' two');
    expect(await s.finish()).toBe(ID);
    expect(api.callsTo(SEND)[0]?.query.get('streaming')).toBe('true');
    expect(api.callsTo(SEND)[0]?.body).toMatchObject({ type: 'text', body: { text: 'one' }, thread_id: 't_1' });
    expect(api.callsTo(PATCH).map((c) => c.body)).toEqual([{ append: ' two', done: false }, { done: true }]);
  });

  it('resends the whole text after a lost append', async () => {
    const api = new MockApi()
      .on(SEND, { status: 202, body: { id: ID } })
      .on(PATCH, { status: 503 }, { status: 202, body: { id: ID, streaming: true } });
    const s = new CortadisClient({ token: 'cta_test', baseUrl: 'https://api.example.test', fetch: api.fetch, retry: { maxRetries: 0 } })
      .messages.stream(room);
    await s.append('one');
    await s.append(' two');
    await s.finish();
    expect(api.callsTo(PATCH).map((c) => c.body)).toEqual([
      { append: ' two', done: false },
      { text: 'one two', done: false },
      { done: true },
    ]);
  });

  it('posts a finished message when finish comes first', async () => {
    const api = new MockApi().on(SEND, { status: 202, body: { id: ID } });
    const s = client(api).messages.stream(room);
    expect(await s.finish('all at once')).toBe(ID);
    expect(api.callsTo(SEND)[0]?.query.get('streaming')).toBeNull();
    expect(() => s.append('more')).toThrow(CortadisError);
  });
});

describe('agent tokens and self', () => {
  const TOKEN = 'tok_01JF8Z9Q3W6M2T4N5P7R8S9V0X';
  const NEXT = 'tok_01JF8Z9Q3W6M2T4N5P7R8S9V0Y';

  it('looks itself up', async () => {
    const api = new MockApi().on('GET /v1/agents/me', {
      status: 200,
      body: { id: AGENT, handle: '@ada/bot', owner: 'usr_01JF8Z5A1B2C3D4E5F6G7H8J9K', owner_handle: '@ada', scopes: ['send'] },
    });
    expect(await client(api).agents.me()).toEqual({
      id: AGENT,
      handle: '@ada/bot',
      owner: 'usr_01JF8Z5A1B2C3D4E5F6G7H8J9K',
      owner_handle: '@ada',
      scopes: ['send'],
    });
  });

  it('rotates a token with a grace period', async () => {
    const api = new MockApi().on(`POST /v1/agents/${AGENT}/tokens/${TOKEN}/rotate`, {
      status: 201,
      body: { id: NEXT, token: 'cta_new', replaces: TOKEN, replaces_expires_at: '2026-12-21T00:00:00Z' },
    });
    const rotated = await client(api).tokens.rotate(agent, TokenId.parse(TOKEN), { graceSeconds: 3600 });
    expect(rotated).toEqual({ id: NEXT, token: 'cta_new', expires_at: null, replaces: TOKEN, replaces_expires_at: '2026-12-21T00:00:00Z' });
    expect(api.calls[0]?.body).toEqual({ grace_seconds: 3600 });
  });

  it('lists, issues and revokes tokens', async () => {
    const api = new MockApi()
      .on(`GET /v1/agents/${AGENT}/tokens`, {
        status: 200,
        body: { tokens: [{ id: TOKEN, label: 'prod', scopes: [], created_at: 'a', last_used_at: 'b' }] },
      })
      .on(`POST /v1/agents/${AGENT}/tokens`, { status: 201, body: { id: NEXT, token: 'cta_x' } })
      .on(`DELETE /v1/agents/${AGENT}/tokens/${TOKEN}`, { status: 204 });
    const c = client(api);
    expect((await c.tokens.list(agent))[0]).toMatchObject({ id: TOKEN, label: 'prod', expires_at: null, revoked_at: null });
    expect(await c.tokens.issue(agent, { label: 'ci', scopes: ['send'], expiresInDays: 30 })).toEqual({ id: NEXT, token: 'cta_x', expires_at: null });
    expect(api.callsTo(`POST /v1/agents/${AGENT}/tokens`)[0]?.body).toEqual({ label: 'ci', scopes: ['send'], expires_in_days: 30 });
    await c.tokens.revoke(agent, TokenId.parse(TOKEN));
    expect(api.callsTo(`DELETE /v1/agents/${AGENT}/tokens/${TOKEN}`)).toHaveLength(1);
  });
});

describe('Cortadis (owner client)', () => {
  const PERSON = 'usr_01JF8Z5A1B2C3D4E5F6G7H8J9K';
  const KEY = 'key_01JF8Z9Q3W6M2T4N5P7R8S9V0X';
  const APP = 'app_01JF8Z9Q3W6M2T4N5P7R8S9V0X';
  const keyView = {
    id: KEY,
    name: 'deploy',
    prefix: 'cdk_abcd1234',
    owner: { type: 'person', id: PERSON },
    created_by: PERSON,
    scopes: ['agents:write', 'tokens:mint', 'future:scope'],
    created_at: '2026-12-20T00:00:00Z',
  };
  const appView = {
    id: APP,
    name: 'Helper',
    owner: { type: 'team', id: 'team_1' },
    created_by: PERSON,
    confidential: true,
    redirect_uris: ['https://example.com/cb'],
    allowed_scopes: ['send', 'read'],
    created_at: 'a',
    updated_at: 'b',
  };

  function owner(api: MockApi): Cortadis {
    return new Cortadis({ token: 'cdk_test', baseUrl: 'https://api.example.test', fetch: api.fetch, retry: { maxRetries: 0 } });
  }

  it('creates, lists and revokes keys, keeping unknown scopes raw', async () => {
    const api = new MockApi()
      .on('POST /v1/keys', { status: 201, body: { key: keyView, secret: 'cdk_secret' } })
      .on('GET /v1/keys', { status: 200, body: { keys: [keyView] } })
      .on(`DELETE /v1/keys/${KEY}`, { status: 204 });
    const c = owner(api);
    const created = await c.keys.create({ name: 'deploy', scopes: ['agents:write', 'tokens:mint'], expiresInDays: 90 });
    expect(created.secret).toBe('cdk_secret');
    expect(api.callsTo('POST /v1/keys')[0]?.body).toEqual({ name: 'deploy', scopes: ['agents:write', 'tokens:mint'], expires_in_days: 90 });
    expect(api.calls[0]?.headers.get('authorization')).toBe('Bearer cdk_test');
    const [key] = await c.keys.list();
    expect(key).toMatchObject({ id: KEY, owner: { type: 'person', id: PERSON }, scopes: ['agents:write', 'tokens:mint'], expires_at: null });
    expect(key?.raw_scopes).toContain('future:scope');
    await c.keys.revoke(ApiKeyId.parse(KEY));
    expect(api.callsTo(`DELETE /v1/keys/${KEY}`)).toHaveLength(1);
  });

  it('manages apps; an unknown owner kind decodes to unknown', async () => {
    const api = new MockApi()
      .on('POST /v1/apps', { status: 201, body: { app: appView, client_secret: 'cds_x' } })
      .on(`PATCH /v1/apps/${APP}`, { status: 200, body: { ...appView, name: 'Renamed' } })
      .on(`POST /v1/apps/${APP}/secret`, { status: 200, body: { app: appView, client_secret: 'cds_y' } })
      .on(`DELETE /v1/apps/${APP}`, { status: 204 });
    const c = owner(api);
    const made = await c.apps.create({ name: 'Helper', redirectUris: ['https://example.com/cb'], allowedScopes: ['send', 'read'], confidential: true });
    expect(made).toMatchObject({ client_secret: 'cds_x', app: { id: APP, owner: { type: 'unknown', raw_type: 'team' } } });
    expect(api.callsTo('POST /v1/apps')[0]?.body).toEqual({
      name: 'Helper',
      redirect_uris: ['https://example.com/cb'],
      allowed_scopes: ['send', 'read'],
      confidential: true,
    });
    const id = AppId.parse(APP);
    expect((await c.apps.update(id, { name: 'Renamed' })).name).toBe('Renamed');
    expect(api.callsTo(`PATCH /v1/apps/${APP}`)[0]?.body).toEqual({ name: 'Renamed' });
    expect((await c.apps.rotateSecret(id)).client_secret).toBe('cds_y');
    await c.apps.delete(id);
  });

  it('creates agents and lists their connected apps', async () => {
    const view = {
      id: AGENT,
      handle: '@ada/triage',
      harness: 'sdk',
      owner: PERSON,
      created_at: 'a',
      mode: 'hibernating',
      held: false,
      inactive: true,
      released: false,
      stopped: false,
      session_number: 0,
    };
    const api = new MockApi()
      .on('POST /v1/agents', { status: 201, body: view })
      .on(`GET /v1/agents/${AGENT}/apps`, {
        status: 200,
        body: { apps: [{ app_id: APP, app_name: 'Helper', person: PERSON, scopes: ['send'], created_at: 'a', refreshed_at: 'b', expires_at: 'c' }] },
      });
    const c = owner(api);
    const made = await c.agents.create({ name: 'triage' });
    expect(made).toMatchObject({ id: AGENT, mode: 'unknown', raw_mode: 'hibernating', display_name: null });
    expect((await c.agents.apps(agent))[0]).toMatchObject({ app_id: APP, scopes: ['send'] });
  });
});

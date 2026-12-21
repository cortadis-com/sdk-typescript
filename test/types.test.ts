import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  AgentId,
  type Block,
  type Envelope,
  type ServerFrame,
  RoomId,
  assertNever,
  decodeEnvelope,
  decodeServerFrame,
  matchFrame,
} from '../src/index.js';
import { AGENT, ROOM, textMessage } from './mock-server.js';
import { firstItem } from './mock-api.js';

describe('typed IDs', () => {
  it('parses and brands by prefix', () => {
    expect(RoomId.parse(ROOM)).toBe(ROOM);
    expect(RoomId.is(AGENT)).toBe(false);
    expect(() => RoomId.parse(AGENT)).toThrow(TypeError);
  });

  it('keeps kinds apart at compile time', () => {
    const room = RoomId.parse(ROOM);
    const agent = AgentId.parse(AGENT);
    const takesRoom = (r: RoomId): RoomId => r;
    takesRoom(room);
    // @ts-expect-error an AgentId is not a RoomId
    takesRoom(agent);
    // @ts-expect-error a plain string is not a RoomId
    takesRoom('room_x');
    expectTypeOf(room).toExtend<string>();
  });
});

describe('decoding', () => {
  it('decodes a text envelope', () => {
    const msg = decodeEnvelope(textMessage(42, 'hello'));
    expect(msg.type).toBe('text');
    expect(msg.trust).toBe('connected');
    if (msg.type === 'text') expect(msg.body.text).toBe('hello');
    expect(msg.seq).toBe(42);
  });

  it('treats an unknown trust label as untrusted', () => {
    const msg = decodeEnvelope(textMessage(1, 'x', { trust: 'somewhat' }));
    expect(msg.trust).toBe('untrusted');
  });

  it('maps unknown message types and block kinds to Unknown cases', () => {
    const hologram = decodeEnvelope(textMessage(1, 'x', { type: 'hologram', body: { depth: 3 } }));
    expect(hologram).toMatchObject({ type: 'unknown', raw_type: 'hologram', body: { depth: 3 } });

    const block = decodeEnvelope(textMessage(2, 'x', { type: 'block', body: { block: 'globe', lat: 1 } }));
    expect(block.type === 'block' && block.body).toEqual({ block: 'unknown', raw_block: 'globe', raw: { block: 'globe', lat: 1 } });

    const known = decodeEnvelope(textMessage(3, 'x', { type: 'block', body: { block: 'tools', items: ['grep'] } }));
    expect(known.type === 'block' && known.body.block).toBe('tools');
  });

  it('rejects envelopes missing required fields', () => {
    expect(() => decodeEnvelope({ type: 'text', body: { text: 'x' } })).toThrow(TypeError);
  });

  it('switches exhaustively over message bodies and blocks', () => {
    const describe = (m: Envelope): string => {
      switch (m.type) {
        case 'text':
        case 'event':
          return m.body.text;
        case 'block':
          return blockName(m.body);
        case 'action':
          return m.body.action;
        case 'unknown':
          return `unknown:${m.raw_type}`;
        default:
          return assertNever(m);
      }
    };
    const blockName = (b: Block): string => (b.block === 'unknown' ? b.raw_block : b.block);
    expect(describe(decodeEnvelope(textMessage(1, 'hi')))).toBe('hi');
  });
});

describe('frames', () => {
  it('decodes known ops and keeps unknown ones', () => {
    expect(decodeServerFrame({ op: 'pong' })).toEqual({ op: 'pong' });
    expect(decodeServerFrame({ op: 'presence', room: ROOM })).toEqual({
      op: 'unknown',
      raw_op: 'presence',
      raw: { op: 'presence', room: ROOM },
    });
    const err = decodeServerFrame({ op: 'error', code: 'teapot', message: 'no', op_ref: 'send' });
    expect(err).toMatchObject({ op: 'error', code: 'unknown', raw_code: 'teapot', op_ref: 'send' });
  });

  it('decodes pushed requests and letters, and streaming answers', () => {
    const request = firstItem('requests.json', 'requests');
    expect(decodeServerFrame({ op: 'request', request })).toMatchObject({ op: 'request', request: { id: request['id'], trust: 'untrusted' } });
    const letter = firstItem('letters-page1.json', 'letters');
    // A letter is untrusted whatever the frame says.
    expect(decodeServerFrame({ op: 'letter', agent: AGENT, trust: 'connected', letter })).toMatchObject({
      op: 'letter',
      agent: AGENT,
      trust: 'untrusted',
      letter: { subject: 'Hi', trust: 'untrusted' },
    });
    expect(decodeServerFrame({ op: 'updated', client_id: 'c1', id: 'msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X', streaming: false })).toEqual({
      op: 'updated',
      client_id: 'c1',
      id: 'msg_01JF8Z9Q3W6M2T4N5P7R8S9V0X',
      streaming: false,
    });
  });

  it('dispatches with matchFrame', () => {
    const frame: ServerFrame = decodeServerFrame({ op: 'subscribed', room: ROOM, seq: 7 });
    const out = matchFrame(frame, {
      event: () => 'event',
      edited: () => 'edited',
      state: () => 'state',
      subscribed: (f) => `subscribed:${f.seq}`,
      unsubscribed: () => 'unsubscribed',
      typing: () => 'typing',
      inbox: () => 'inbox',
      sent: () => 'sent',
      updated: () => 'updated',
      request: () => 'request',
      letter: () => 'letter',
      error: () => 'error',
      pong: () => 'pong',
      unknown: () => 'unknown',
    });
    expect(out).toBe('subscribed:7');
  });
});

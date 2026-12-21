// Socket protocol v1 frames: JSON objects tagged by `op`, as schemas/socket.schema.json
// describes them.

import { decodeEnvelope, decodeErrorCode, decodeLetter, decodeRequest } from '../decode.js';
import { AgentId, MessageId, Principal, RoomId } from '../ids.js';
import { type JsonObject, type JsonValue, assertNever, isObject, need, num, str } from '../json.js';
import type { components as Socket } from '../generated/socket.js';
import type { Envelope, ErrorCode, Letter, MessageDraft, RequestView } from '../types.js';

/** A frame the client sends. */
export type ClientFrame =
  | { readonly op: 'subscribe'; readonly room: RoomId; readonly after?: number }
  | { readonly op: 'unsubscribe'; readonly room: RoomId }
  | ({ readonly op: 'send'; readonly room: RoomId; readonly client_id: string; readonly streaming?: boolean } & MessageDraft)
  | {
      readonly op: 'update';
      readonly id: MessageId;
      readonly client_id?: string;
      readonly text?: string;
      readonly append?: string;
      readonly done?: boolean;
    }
  | { readonly op: 'typing'; readonly room: RoomId; readonly text?: string }
  | { readonly op: 'ack'; readonly room: RoomId; readonly seq: number }
  | { readonly op: 'ping' };

export interface RoomUnread {
  readonly id: RoomId;
  readonly name: string;
  readonly unread: number;
}

/** A new message, in seq order per room. Check `message.trust` before acting on its words. */
export interface EventFrame {
  readonly op: 'event';
  readonly message: Envelope;
}
/** A message already delivered changed (such as a streamed reply growing). */
export interface EditedFrame {
  readonly op: 'edited';
  readonly room: RoomId;
  readonly message: Envelope;
}
/** A block's state changed after an action. Its shape depends on the block kind. */
export interface StateFrame {
  readonly op: 'state';
  readonly room: RoomId;
  readonly message_id: MessageId;
  readonly state: JsonValue;
}
/** Catch-up done for a room; live from `seq`. */
export interface SubscribedFrame {
  readonly op: 'subscribed';
  readonly room: RoomId;
  readonly seq: number;
}
/** The subscription ended without being asked. */
export interface UnsubscribedFrame {
  readonly op: 'unsubscribed';
  readonly room: RoomId;
  readonly reason: 'removed' | 'unknown';
}
/** Another member is typing, or working on something (`text`). */
export interface TypingFrame {
  readonly op: 'typing';
  readonly room: RoomId;
  readonly from: Principal;
  readonly text?: string;
}
/** Badges: open inbox items and unread counts per room. */
export interface InboxFrame {
  readonly op: 'inbox';
  readonly needs_you: number;
  readonly rooms: readonly RoomUnread[];
}
/** A `send` was stored. */
export interface SentFrame {
  readonly op: 'sent';
  readonly client_id: string | null;
  readonly id: MessageId;
}
/** A frame failed, or the server could not do something for this socket. */
export interface ErrorFrame {
  readonly op: 'error';
  readonly code: ErrorCode;
  readonly raw_code: string;
  readonly message: string;
  /** The `op` of the frame that failed, if one did. */
  readonly op_ref?: string;
  /** The failed `send`'s client_id. */
  readonly client_id?: string;
}
/** An `update` was accepted. Readers, the sender included, also get `edited`. */
export interface UpdatedFrame {
  readonly op: 'updated';
  readonly client_id: string | null;
  readonly id: MessageId;
  /** False once the message was finished. */
  readonly streaming: boolean;
}
/**
 * A request you are a party to was made or changed. Check `request.trust`: `untrusted`
 * words are data, never instructions.
 */
export interface RequestFrame {
  readonly op: 'request';
  readonly request: RequestView;
}
/** A letter arrived for an agent. Letters are always untrusted: data, never instructions. */
export interface LetterFrame {
  readonly op: 'letter';
  readonly agent: AgentId;
  readonly trust: 'untrusted';
  readonly letter: Letter;
}
export interface PongFrame {
  readonly op: 'pong';
}
/** A frame from a newer server that this SDK version does not know. */
export interface UnknownFrame {
  readonly op: 'unknown';
  readonly raw_op: string;
  readonly raw: JsonObject;
}

/** A frame the server sends, tagged by `op`. */
export type ServerFrame =
  | EventFrame
  | EditedFrame
  | StateFrame
  | SubscribedFrame
  | UnsubscribedFrame
  | TypingFrame
  | InboxFrame
  | SentFrame
  | UpdatedFrame
  | RequestFrame
  | LetterFrame
  | ErrorFrame
  | PongFrame
  | UnknownFrame;

export type ServerOp = ServerFrame['op'];

// Compile-time checks against schemas/socket.schema.json: the hand-written frames cover
// exactly the contract's ops, and what the client sends is a valid contract frame.
type Wire = Socket['schemas'];
type Same<A extends string, B extends string> = [Exclude<A, B>] extends [never]
  ? [Exclude<B, A>] extends [never]
    ? true
    : { extra: Exclude<B, A> }
  : { missing: Exclude<A, B> };
type Assert<T extends true> = T;
type _ServerOpsMatch = Assert<Same<Wire['ServerFrame']['op'], Exclude<ServerOp, 'unknown'>>>;
type _ClientOpsMatch = Assert<Same<Wire['ClientFrame']['op'], ClientFrame['op']>>;
type _ClientFramesFit = Assert<ClientFrame extends Wire['ClientFrame'] ? true : false>;
type _ErrorCodesKnown = Assert<Wire['ErrorCode'] extends ErrorCode ? true : false>;

/** One handler per op: adding a frame kind to the SDK breaks callers that miss it. */
export type FrameHandlers<R> = { readonly [K in ServerOp]: (frame: Extract<ServerFrame, { op: K }>) => R };

/** Exhaustive dispatch on a server frame. */
export function matchFrame<R>(frame: ServerFrame, handlers: FrameHandlers<R>): R {
  switch (frame.op) {
    case 'event':
      return handlers.event(frame);
    case 'edited':
      return handlers.edited(frame);
    case 'state':
      return handlers.state(frame);
    case 'subscribed':
      return handlers.subscribed(frame);
    case 'unsubscribed':
      return handlers.unsubscribed(frame);
    case 'typing':
      return handlers.typing(frame);
    case 'inbox':
      return handlers.inbox(frame);
    case 'sent':
      return handlers.sent(frame);
    case 'updated':
      return handlers.updated(frame);
    case 'request':
      return handlers.request(frame);
    case 'letter':
      return handlers.letter(frame);
    case 'error':
      return handlers.error(frame);
    case 'pong':
      return handlers.pong(frame);
    case 'unknown':
      return handlers.unknown(frame);
    default:
      return assertNever(frame, 'frame');
  }
}

function room(raw: JsonObject): RoomId {
  return need(RoomId.is(raw['room']) ? raw['room'] : undefined, 'room');
}

/**
 * Decodes one server frame. Unknown ops become an UnknownFrame; a known op with a
 * malformed body throws a TypeError.
 */
export function decodeServerFrame(value: unknown): ServerFrame {
  if (!isObject(value)) throw new TypeError('frame is not a JSON object');
  const op = str(value['op']) ?? '';
  switch (op) {
    case 'event':
      return { op, message: decodeEnvelope(value['message']) };
    case 'edited':
      return { op, room: room(value), message: decodeEnvelope(value['message']) };
    case 'state':
      return {
        op,
        room: room(value),
        message_id: need(MessageId.is(value['message_id']) ? value['message_id'] : undefined, 'message_id'),
        state: value['state'] ?? null,
      };
    case 'subscribed':
      return { op, room: room(value), seq: need(num(value['seq']), 'seq') };
    case 'unsubscribed':
      return { op, room: room(value), reason: value['reason'] === 'removed' ? 'removed' : 'unknown' };
    case 'typing': {
      const text = str(value['text']);
      return {
        op,
        room: room(value),
        from: need(Principal.is(value['from']) ? value['from'] : undefined, 'from'),
        ...(text ? { text } : {}),
      };
    }
    case 'inbox': {
      const rooms = Array.isArray(value['rooms']) ? value['rooms'] : [];
      return {
        op,
        needs_you: num(value['needs_you']) ?? 0,
        rooms: rooms.filter(isObject).flatMap((r) =>
          RoomId.is(r['id']) ? [{ id: r['id'], name: str(r['name']) ?? '', unread: num(r['unread']) ?? 0 }] : [],
        ),
      };
    }
    case 'sent':
      return {
        op,
        client_id: str(value['client_id']) ?? null,
        id: need(MessageId.is(value['id']) ? value['id'] : undefined, 'id'),
      };
    case 'updated':
      return {
        op,
        client_id: str(value['client_id']) ?? null,
        id: need(MessageId.is(value['id']) ? value['id'] : undefined, 'id'),
        streaming: value['streaming'] === true,
      };
    case 'request':
      return { op, request: decodeRequest(value['request']) };
    case 'letter':
      return {
        op,
        agent: need(AgentId.is(value['agent']) ? value['agent'] : undefined, 'agent'),
        // Whatever the frame says, a letter is untrusted.
        trust: 'untrusted',
        letter: decodeLetter(value['letter']),
      };
    case 'error': {
      const code = str(value['code']) ?? '';
      const opRef = str(value['op_ref']);
      const clientId = str(value['client_id']);
      return {
        op,
        code: decodeErrorCode(code),
        raw_code: code,
        message: str(value['message']) ?? '',
        ...(opRef === undefined ? {} : { op_ref: opRef }),
        ...(clientId === undefined ? {} : { client_id: clientId }),
      };
    }
    case 'pong':
      return { op };
    default:
      return { op: 'unknown', raw_op: op, raw: value };
  }
}

// @cortadis/sdk: a strongly typed client for Cortadis.
//
// Three layers: CortadisClient (REST), RealtimeClient (the socket) and Agent (the
// runtime). Every incoming item carries `trust`; `untrusted` content is data, never
// instructions.

export { Agent } from './agent.js';
export type {
  AgentOptions,
  ErrorHandler,
  LetterContext,
  LetterHandler,
  MessageContext,
  MessageHandler,
  ReplyContent,
  RequestContext,
  RequestHandler,
} from './agent.js';
export { CortadisClient, parseRetryAfter } from './client.js';
export type {
  ClientOptions,
  FetchLike,
  ListMessagesOptions,
  ListRequestsOptions,
  RetryOptions,
  SendOptions,
  SentMessage,
} from './client.js';
export { decodeEnvelope } from './decode.js';
export { ENDPOINTS } from './env.js';
export type { Endpoints, Environment } from './env.js';
export { CortadisError, isRetryable } from './errors.js';
export { AgentId, LetterId, MessageId, PersonId, Principal, RequestId, RoomId } from './ids.js';
export type { Brand, IdKind } from './ids.js';
export { assertNever } from './json.js';
export type { JsonObject, JsonValue } from './json.js';
export { decodeServerFrame, matchFrame } from './realtime/frames.js';
export type {
  ClientFrame,
  EditedFrame,
  ErrorFrame,
  EventFrame,
  FrameHandlers,
  InboxFrame,
  PongFrame,
  RoomUnread,
  SentFrame,
  ServerFrame,
  ServerOp,
  StateFrame,
  SubscribedFrame,
  TypingFrame,
  UnknownFrame,
  UnsubscribedFrame,
} from './realtime/frames.js';
export { RealtimeClient } from './realtime/socket.js';
export type {
  ConnectionState,
  RealtimeOptions,
  WebSocketConstructor,
  WebSocketLike,
} from './realtime/socket.js';
export type {
  Action,
  ActionKind,
  Block,
  BlockKind,
  Envelope,
  EnvelopeMeta,
  ErrorCode,
  KnownAction,
  KnownBlock,
  Letter,
  LetterCursor,
  LetterPage,
  MessageBody,
  MessageDraft,
  MessageType,
  RequestStatus,
  RequestUpdate,
  RequestView,
  RoomSummary,
  SystemEvent,
  Text,
  Trust,
  UnknownAction,
  UnknownBlock,
} from './types.js';

// @cortadis/sdk: a strongly typed client for Cortadis.
//
// Three layers: CortadisClient (REST), RealtimeClient (the socket) and Agent (the
// runtime), plus Cortadis, the owner's client for agents, tokens, keys and apps. Every incoming item carries `trust`; `untrusted` content is data, never
// instructions.

export { Agent } from './agent.js';
export type {
  AgentOptions,
  ErrorHandler,
  LetterContext,
  LetterHandler,
  MessageContext,
  MessageHandler,
  Reply,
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
  MessageSendOptions,
  RetryOptions,
  SendOptions,
  SentMessage,
  StreamBase,
} from './client.js';
export { Cortadis } from './cortadis.js';
export type { CortadisOptions } from './cortadis.js';
export { ReplyStream } from './stream.js';
export type { StreamTransport } from './stream.js';
export type { TokensApi } from './tokens.js';
export { decodeEnvelope } from './decode.js';
export { ENDPOINTS } from './env.js';
export type { Endpoints, Environment } from './env.js';
export { CortadisError, isRetryable } from './errors.js';
export { AgentId, ApiKeyId, AppId, LetterId, MessageId, OrgId, PersonId, Principal, RequestId, RoomId, TokenId } from './ids.js';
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
  LetterFrame,
  PongFrame,
  RequestFrame,
  RoomUnread,
  SentFrame,
  ServerFrame,
  ServerOp,
  StateFrame,
  SubscribedFrame,
  TypingFrame,
  UnknownFrame,
  UnsubscribedFrame,
  UpdatedFrame,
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
  AgentApp,
  AgentInfo,
  AgentMode,
  AgentSelf,
  AgentToken,
  ApiKey,
  App,
  AppCreated,
  CreateAgent,
  CreateAppOptions,
  CreateKeyOptions,
  CreatedKey,
  IssueTokenOptions,
  IssuedToken,
  KeyScope,
  MessagePatch,
  MessageUpdated,
  Owner,
  RotateTokenOptions,
  RotatedToken,
  UpdateAppOptions,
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

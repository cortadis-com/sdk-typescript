// Turns wire JSON into the public types. Checks what the SDK relies on (tags, IDs,
// required fields) and maps anything a newer server added to an explicit Unknown case,
// instead of failing or dropping it.

import { AgentId, ApiKeyId, AppId, LetterId, MessageId, OrgId, PersonId, Principal, RequestId, RoomId, TokenId } from './ids.js';
import { type JsonObject, isObject, need, num, str } from './json.js';
import type {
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
  CreatedKey,
  IssuedToken,
  KeyScope,
  MessageUpdated,
  Owner,
  RotatedToken,
  Block,
  BlockKind,
  Envelope,
  ErrorCode,
  KnownAction,
  KnownBlock,
  Letter,
  LetterCursor,
  LetterPage,
  MessageBody,
  RequestView,
  RequestStatus,
  RoomSummary,
  Trust,
} from './types.js';

/** Fails to compile when `Listed` misses a member of `All`: a new kind in the contract must be listed here. */
type Complete<All extends string, Listed extends string> = [Exclude<All, Listed>] extends [never]
  ? true
  : { missing: Exclude<All, Listed> };
type Assert<T extends true> = T;

const BLOCK_KINDS = [
  'agenda', 'approval', 'chart', 'checklist', 'code', 'diff', 'doc', 'file', 'files', 'flight',
  'html', 'images', 'meeting', 'mermaid', 'poll', 'pr', 'receipt', 'slots', 'svg', 'table',
  'task', 'terminal', 'tools', 'vega',
] as const satisfies readonly BlockKind[];
type _blocksComplete = Assert<Complete<BlockKind, (typeof BLOCK_KINDS)[number]>>;

const ACTION_KINDS = [
  'approve', 'check', 'deny', 'pick_slot', 'uncheck', 'vote',
] as const satisfies readonly ActionKind[];
type _actionsComplete = Assert<Complete<ActionKind, (typeof ACTION_KINDS)[number]>>;

const ERROR_CODES = [
  'unauthenticated', 'forbidden', 'not_found', 'invalid', 'conflict', 'deadlock',
  'authorization_pending', 'expired_token', 'rate_limited', 'unavailable', 'internal',
] as const satisfies readonly ErrorCode[];
type _errorsComplete = Assert<Complete<Exclude<ErrorCode, 'unknown'>, (typeof ERROR_CODES)[number]>>;

const REQUEST_STATUSES = ['open', 'accepted', 'done', 'declined', 'cancelled'] as const;
type _statusesComplete = Assert<Complete<Exclude<RequestStatus, 'unknown'>, (typeof REQUEST_STATUSES)[number]>>;

const KEY_SCOPES = [
  'agents:read', 'agents:write', 'tokens:mint', 'rooms:read', 'rooms:write', 'messages:write',
  'requests:read', 'requests:write', 'mail:read', 'mail:write',
] as const satisfies readonly KeyScope[];
type _keyScopesComplete = Assert<Complete<KeyScope, (typeof KEY_SCOPES)[number]>>;

const AGENT_MODES = ['always-on', 'attached', 'offline'] as const satisfies readonly AgentMode[];

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return (values as readonly unknown[]).includes(value) ? (value as T) : undefined;
}

export function decodeErrorCode(value: unknown): ErrorCode {
  return oneOf(ERROR_CODES, value) ?? 'unknown';
}

/** Anything other than `connected` is treated as untrusted. */
export function decodeTrust(value: unknown): Trust {
  return value === 'connected' ? 'connected' : 'untrusted';
}

function id<T extends string>(kind: { is(v: unknown): v is T }, value: unknown, what: string): T {
  return need(kind.is(value) ? value : undefined, what);
}

function optId<T extends string>(kind: { is(v: unknown): v is T }, value: unknown): T | undefined {
  return kind.is(value) ? value : undefined;
}

function object(value: unknown, what: string): JsonObject {
  return need(isObject(value) ? value : undefined, what);
}

export function decodeBlock(value: unknown): Block {
  const raw = object(value, 'block');
  const kind = str(raw['block']);
  if (oneOf(BLOCK_KINDS, kind)) return raw as unknown as KnownBlock;
  return { block: 'unknown', raw_block: kind ?? '', raw };
}

export function decodeAction(value: unknown): Action {
  const raw = object(value, 'action');
  const kind = str(raw['action']);
  if (oneOf(ACTION_KINDS, kind)) return raw as unknown as KnownAction;
  return { action: 'unknown', raw_action: kind ?? '', raw };
}

function decodeBody(raw: JsonObject): MessageBody {
  const type = str(raw['type']);
  const body = raw['body'];
  switch (type) {
    case 'text':
    case 'event':
      return { type, body: { text: need(str(object(body, 'body')['text']), 'body.text') } };
    case 'block':
      return { type, body: decodeBlock(body) };
    case 'action':
      return { type, body: decodeAction(body) };
    default:
      return { type: 'unknown', raw_type: type ?? '', body: body ?? null };
  }
}

export function decodeEnvelope(value: unknown): Envelope {
  const raw = object(value, 'message');
  const mentions = Array.isArray(raw['mentions'])
    ? raw['mentions'].filter((m): m is Principal => Principal.is(m))
    : undefined;
  const handles = Array.isArray(raw['mention_handles'])
    ? raw['mention_handles'].filter((h): h is string => typeof h === 'string')
    : undefined;
  return {
    v: num(raw['v']) ?? 1,
    id: id(MessageId, raw['id'], 'message.id'),
    room: id(RoomId, raw['room'], 'message.room'),
    from: id(Principal, raw['from'], 'message.from'),
    from_handle: str(raw['from_handle']) ?? null,
    trust: decodeTrust(raw['trust']),
    at: need(str(raw['at']), 'message.at'),
    summary: str(raw['summary']) ?? '',
    seq: num(raw['seq']) ?? null,
    session: num(raw['session']) ?? null,
    client_id: str(raw['client_id']) ?? null,
    correlation_id: optId(MessageId, raw['correlation_id']) ?? null,
    thread_id: str(raw['thread_id']) ?? null,
    ...(mentions ? { mentions } : {}),
    ...(handles ? { mention_handles: handles } : {}),
    ...(raw['state'] !== undefined ? { state: raw['state'] } : {}),
    ...(raw['streaming'] === true ? { streaming: true } : {}),
    ...decodeBody(raw),
  };
}

export function decodeRoomSummary(value: unknown): RoomSummary {
  const raw = object(value, 'room');
  return {
    id: id(RoomId, raw['id'], 'room.id'),
    name: str(raw['name']) ?? '',
    topic: str(raw['topic']) ?? '',
    owner_handle: str(raw['owner_handle']) ?? '',
    personal: raw['personal'] === true,
    unread: num(raw['unread']) ?? 0,
  };
}

export function decodeRequest(value: unknown): RequestView {
  const raw = object(value, 'request');
  const status = str(raw['status']) ?? '';
  const opt = (key: string): { [k: string]: string } => {
    const v = str(raw[key]);
    return v === undefined ? {} : { [key]: v };
  };
  return {
    id: id(RequestId, raw['id'], 'request.id'),
    room: id(RoomId, raw['room'], 'request.room'),
    requester: id(Principal, raw['requester'], 'request.requester'),
    requester_handle: str(raw['requester_handle']) ?? '',
    assignee: id(Principal, raw['assignee'], 'request.assignee'),
    assignee_handle: str(raw['assignee_handle']) ?? '',
    title: str(raw['title']) ?? '',
    blocking: raw['blocking'] === true,
    status: oneOf(REQUEST_STATUSES, status) ?? 'unknown',
    raw_status: status,
    created_at: str(raw['created_at']) ?? '',
    updated_at: str(raw['updated_at']) ?? '',
    overdue: raw['overdue'] === true,
    trust: decodeTrust(raw['trust']),
    ...opt('details'),
    ...opt('due_at'),
    ...opt('note'),
    ...opt('resolved_at'),
  };
}

export function decodeLetter(value: unknown): Letter {
  const raw = object(value, 'letter');
  const direction = str(raw['direction']);
  return {
    id: id(LetterId, raw['id'], 'letter.id'),
    sender: str(raw['sender']) ?? '',
    recipient: str(raw['recipient']) ?? '',
    subject: str(raw['subject']) ?? '',
    body: str(raw['body']) ?? '',
    received_at: str(raw['received_at']) ?? '',
    direction: direction === 'in' || direction === 'out' ? direction : 'unknown',
    status: str(raw['status']) ?? '',
    unverified: raw['unverified'] === true,
    quarantined: raw['quarantined'] === true,
    trust: 'untrusted',
  };
}

export function decodeLetterPage(value: unknown): LetterPage {
  const raw = object(value, 'letter page');
  const letters = Array.isArray(raw['letters']) ? raw['letters'].map(decodeLetter) : [];
  const next = raw['next'];
  let cursor: LetterCursor | null = null;
  if (isObject(next)) {
    const before = str(next['before']);
    const beforeId = optId(LetterId, next['before_id']);
    if (before !== undefined && beforeId !== undefined) cursor = { before, before_id: beforeId };
  }
  return { letters, next: cursor };
}


/** Optional string field: the value, or null when absent or null. */
function optStr(raw: JsonObject, key: string): string | null {
  return str(raw[key]) ?? null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function decodeMessageUpdated(value: unknown): MessageUpdated {
  const raw = object(value, 'update');
  return { id: id(MessageId, raw['id'], 'update.id'), streaming: raw['streaming'] === true };
}

export function decodeAgentSelf(value: unknown): AgentSelf {
  const raw = object(value, 'agent');
  return {
    id: id(AgentId, raw['id'], 'agent.id'),
    handle: str(raw['handle']) ?? '',
    owner: id(PersonId, raw['owner'], 'agent.owner'),
    owner_handle: str(raw['owner_handle']) ?? '',
    scopes: strings(raw['scopes']),
  };
}

export function decodeAgentInfo(value: unknown): AgentInfo {
  const raw = object(value, 'agent');
  const mode = str(raw['mode']) ?? '';
  return {
    id: id(AgentId, raw['id'], 'agent.id'),
    handle: str(raw['handle']) ?? '',
    display_name: optStr(raw, 'display_name'),
    harness: str(raw['harness']) ?? '',
    owner: id(PersonId, raw['owner'], 'agent.owner'),
    created_at: str(raw['created_at']) ?? '',
    mode: oneOf(AGENT_MODES, mode) ?? 'unknown',
    raw_mode: mode,
    held: raw['held'] === true,
    inactive: raw['inactive'] === true,
    released: raw['released'] === true,
    stopped: raw['stopped'] === true,
    session_number: num(raw['session_number']) ?? 0,
    last_seen: optStr(raw, 'last_seen'),
  };
}

export function decodeAgentToken(value: unknown): AgentToken {
  const raw = object(value, 'token');
  return {
    id: id(TokenId, raw['id'], 'token.id'),
    label: optStr(raw, 'label'),
    scopes: strings(raw['scopes']),
    created_at: str(raw['created_at']) ?? '',
    last_used_at: str(raw['last_used_at']) ?? '',
    expires_at: optStr(raw, 'expires_at'),
    revoked_at: optStr(raw, 'revoked_at'),
  };
}

export function decodeIssuedToken(value: unknown): IssuedToken {
  const raw = object(value, 'token');
  return {
    id: id(TokenId, raw['id'], 'token.id'),
    token: need(str(raw['token']), 'token.token'),
    expires_at: optStr(raw, 'expires_at'),
  };
}

export function decodeRotatedToken(value: unknown): RotatedToken {
  const raw = object(value, 'token');
  return {
    ...decodeIssuedToken(raw),
    replaces: id(TokenId, raw['replaces'], 'token.replaces'),
    replaces_expires_at: optStr(raw, 'replaces_expires_at'),
  };
}

export function decodeOwner(value: unknown): Owner {
  const raw = object(value, 'owner');
  const type = str(raw['type']) ?? '';
  if (type === 'person') return { type, id: id(PersonId, raw['id'], 'owner.id') };
  if (type === 'org') return { type, id: id(OrgId, raw['id'], 'owner.id') };
  return { type: 'unknown', raw_type: type };
}

export function decodeApiKey(value: unknown): ApiKey {
  const raw = object(value, 'key');
  const scopes = strings(raw['scopes']);
  return {
    id: id(ApiKeyId, raw['id'], 'key.id'),
    name: str(raw['name']) ?? '',
    prefix: str(raw['prefix']) ?? '',
    owner: decodeOwner(raw['owner']),
    created_by: id(PersonId, raw['created_by'], 'key.created_by'),
    scopes: scopes.flatMap((s) => oneOf(KEY_SCOPES, s) ?? []),
    raw_scopes: scopes,
    created_at: str(raw['created_at']) ?? '',
    expires_at: optStr(raw, 'expires_at'),
    last_used_at: optStr(raw, 'last_used_at'),
    revoked_at: optStr(raw, 'revoked_at'),
  };
}

export function decodeCreatedKey(value: unknown): CreatedKey {
  const raw = object(value, 'created key');
  return { key: decodeApiKey(raw['key']), secret: need(str(raw['secret']), 'secret') };
}

export function decodeApp(value: unknown): App {
  const raw = object(value, 'app');
  return {
    id: id(AppId, raw['id'], 'app.id'),
    name: str(raw['name']) ?? '',
    owner: decodeOwner(raw['owner']),
    created_by: id(PersonId, raw['created_by'], 'app.created_by'),
    confidential: raw['confidential'] === true,
    redirect_uris: strings(raw['redirect_uris']),
    allowed_scopes: strings(raw['allowed_scopes']),
    created_at: str(raw['created_at']) ?? '',
    updated_at: str(raw['updated_at']) ?? '',
  };
}

export function decodeAppCreated(value: unknown): AppCreated {
  const raw = object(value, 'app');
  return { app: decodeApp(raw['app']), client_secret: optStr(raw, 'client_secret') };
}

export function decodeAgentApp(value: unknown): AgentApp {
  const raw = object(value, 'agent app');
  return {
    app_id: id(AppId, raw['app_id'], 'app_id'),
    app_name: str(raw['app_name']) ?? '',
    person: id(PersonId, raw['person'], 'person'),
    scopes: strings(raw['scopes']),
    created_at: str(raw['created_at']) ?? '',
    refreshed_at: str(raw['refreshed_at']) ?? '',
    expires_at: str(raw['expires_at']) ?? '',
  };
}

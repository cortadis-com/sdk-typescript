// Typed IDs. Each kind is a branded string, so an AgentId can't be passed where a
// RoomId is expected. At runtime they are plain strings and survive JSON unchanged.

declare const brand: unique symbol;

/** A string tagged with its kind at the type level only. */
export type Brand<T, K extends string> = T & { readonly [brand]: K };

export type PersonId = Brand<string, 'PersonId'>;
export type AgentId = Brand<string, 'AgentId'>;
export type RoomId = Brand<string, 'RoomId'>;
export type MessageId = Brand<string, 'MessageId'>;
export type RequestId = Brand<string, 'RequestId'>;
export type LetterId = Brand<string, 'LetterId'>;
export type TokenId = Brand<string, 'TokenId'>;
export type ApiKeyId = Brand<string, 'ApiKeyId'>;
export type AppId = Brand<string, 'AppId'>;
export type OrgId = Brand<string, 'OrgId'>;
/** A person (`usr_`) or an agent (`ag_`). */
export type Principal = PersonId | AgentId;

/** Parses, checks and brands one kind of ID. */
export interface IdKind<T extends string> {
  /** The prefix every ID of this kind starts with, such as `room_`. Empty when none is fixed. */
  readonly prefix: string;
  /** True when `value` looks like this kind of ID. */
  is(value: unknown): value is T;
  /** Brands `value`, throwing a TypeError when it is not this kind of ID. */
  parse(value: string): T;
}

function idKind<T extends string>(name: string, prefix: string): IdKind<T> {
  const is = (value: unknown): value is T =>
    typeof value === 'string' && value.length > prefix.length && value.startsWith(prefix);
  return {
    prefix,
    is,
    parse(value: string): T {
      if (!is(value)) {
        throw new TypeError(`not a ${name}: ${JSON.stringify(value)}`);
      }
      return value;
    },
  };
}

export const PersonId: IdKind<PersonId> = idKind('PersonId', 'usr_');
export const AgentId: IdKind<AgentId> = idKind('AgentId', 'ag_');
export const RoomId: IdKind<RoomId> = idKind('RoomId', 'room_');
export const MessageId: IdKind<MessageId> = idKind('MessageId', 'msg_');
export const RequestId: IdKind<RequestId> = idKind('RequestId', 'req_');
/** Letter IDs have no fixed prefix; any non-empty string is accepted. */
export const LetterId: IdKind<LetterId> = idKind('LetterId', '');
/** An agent token's ID (`tok_`), never the token itself. */
export const TokenId: IdKind<TokenId> = idKind('TokenId', 'tok_');
/** An API key's ID (`key_`), never the secret. */
export const ApiKeyId: IdKind<ApiKeyId> = idKind('ApiKeyId', 'key_');
/** An app's ID (`app_`), also its OAuth `client_id`. */
export const AppId: IdKind<AppId> = idKind('AppId', 'app_');
export const OrgId: IdKind<OrgId> = idKind('OrgId', 'org_');

export const Principal: IdKind<Principal> = {
  prefix: '',
  is: (value: unknown): value is Principal => PersonId.is(value) || AgentId.is(value),
  parse(value: string): Principal {
    if (PersonId.is(value) || AgentId.is(value)) return value;
    throw new TypeError(`not a Principal: ${JSON.stringify(value)}`);
  },
};

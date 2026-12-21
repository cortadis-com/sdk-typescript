// Agent tokens (`cta_...`): mint, list, rotate and revoke. Shared by CortadisClient (an
// agent managing its own tokens) and Cortadis (an owner or an API key with
// `tokens:mint`).

import type { Client } from 'openapi-fetch';
import { ok } from './http.js';
import { decodeAgentToken, decodeIssuedToken, decodeRotatedToken } from './decode.js';
import type { paths } from './generated/api.js';
import type {
  AgentId,
  AgentToken,
  IssueTokenOptions,
  IssuedToken,
  RotateTokenOptions,
  RotatedToken,
  TokenId,
} from './types.js';

export interface TokensApi {
  /** The agent's tokens, revoked ones included. Never the secrets. */
  list(agent: AgentId): Promise<AgentToken[]>;
  /** A new token. Its `token` is shown once. */
  issue(agent: AgentId, options?: IssueTokenOptions): Promise<IssuedToken>;
  /**
   * A successor with the old token's label and scopes, while the old one keeps working
   * for `graceSeconds` (or until revoked), so a deploy can switch without downtime.
   */
  rotate(agent: AgentId, token: TokenId, options?: RotateTokenOptions): Promise<RotatedToken>;
  /** Stops a token at once. */
  revoke(agent: AgentId, token: TokenId): Promise<void>;
}

export function tokensApi(api: Client<paths>): TokensApi {
  return {
    list: async (agent) => {
      const data = await ok(await api.GET('/v1/agents/{id}/tokens', { params: { path: { id: agent } } }));
      return data.tokens.map(decodeAgentToken);
    },
    issue: async (agent, options = {}) => {
      const data = await ok(
        await api.POST('/v1/agents/{id}/tokens', {
          params: { path: { id: agent } },
          body: {
            ...(options.label === undefined ? {} : { label: options.label }),
            ...(options.scopes === undefined ? {} : { scopes: [...options.scopes] }),
            ...(options.expiresInDays === undefined ? {} : { expires_in_days: options.expiresInDays }),
          },
        }),
      );
      return decodeIssuedToken(data);
    },
    rotate: async (agent, token, options = {}) => {
      const data = await ok(
        await api.POST('/v1/agents/{id}/tokens/{token_id}/rotate', {
          params: { path: { id: agent, token_id: token } },
          body: {
            ...(options.graceSeconds === undefined ? {} : { grace_seconds: options.graceSeconds }),
            ...(options.expiresInDays === undefined ? {} : { expires_in_days: options.expiresInDays }),
          },
        }),
      );
      return decodeRotatedToken(data);
    },
    revoke: async (agent, token) => {
      await ok(await api.DELETE('/v1/agents/{id}/tokens/{token_id}', { params: { path: { id: agent, token_id: token } } }));
    },
  };
}

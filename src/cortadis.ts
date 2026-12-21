// The owner's client: agents, their tokens and connected apps, API keys and apps. For
// automation and deploy scripts; a running agent uses `Agent` (or `CortadisClient`) with
// its own `cta_` token instead.
//
// Auth: an API key (`cdk_...`) reaches agents (`agents:read`, `agents:write`), agent
// tokens (`tokens:mint`) and an agent's connected apps (`agents:read`). Managing keys
// and apps themselves needs a person's session token: an API key can't mint more keys.

import type { Client } from 'openapi-fetch';
import { type ClientOptions, createApi } from './client.js';
import { decodeAgentApp, decodeAgentInfo, decodeApiKey, decodeApp, decodeAppCreated, decodeCreatedKey } from './decode.js';
import type { paths } from './generated/api.js';
import { ok } from './http.js';
import { type TokensApi, tokensApi } from './tokens.js';
import type {
  AgentApp,
  AgentId,
  AgentInfo,
  ApiKey,
  ApiKeyId,
  App,
  AppCreated,
  AppId,
  CreateAgent,
  CreateAppOptions,
  CreateKeyOptions,
  CreatedKey,
  UpdateAppOptions,
} from './types.js';

export interface CortadisOptions extends Omit<ClientOptions, 'token'> {
  /** An API key (`cdk_...`), or a person's session token. Sent as `Authorization: Bearer`. */
  readonly token: string;
}

/**
 * ```ts
 * const cortadis = new Cortadis({ token: process.env.CORTADIS_API_KEY! }); // cdk_...
 * const agent = await cortadis.agents.create({ name: 'triage' });
 * const { token } = await cortadis.tokens.issue(agent.id, { label: 'prod' });
 * ```
 */
export class Cortadis {
  readonly #api: Client<paths>;
  /** Mint, list, rotate and revoke agent tokens (`tokens:mint`). */
  readonly tokens: TokensApi;

  constructor(options: CortadisOptions) {
    this.#api = createApi(options);
    this.tokens = tokensApi(this.#api);
  }

  readonly agents = {
    /** Your agents. */
    list: async (): Promise<AgentInfo[]> => {
      const data = await ok(await this.#api.GET('/v1/agents'));
      return data.agents.map(decodeAgentInfo);
    },
    get: async (id: AgentId): Promise<AgentInfo> =>
      decodeAgentInfo(await ok(await this.#api.GET('/v1/agents/{id}', { params: { path: { id } } }))),
    /** A new agent, `@<you>/<name>`. Mint it a token with `tokens.issue`. */
    create: async (input: CreateAgent): Promise<AgentInfo> =>
      decodeAgentInfo(await ok(await this.#api.POST('/v1/agents', { body: input }))),
    /** The apps people have connected to this agent. */
    apps: async (id: AgentId): Promise<AgentApp[]> => {
      const data = await ok(await this.#api.GET('/v1/agents/{id}/apps', { params: { path: { id } } }));
      return data.apps.map(decodeAgentApp);
    },
    /** Disconnect an app from the agent: its tokens stop working at once. */
    disconnectApp: async (id: AgentId, app: AppId): Promise<void> => {
      await ok(await this.#api.DELETE('/v1/agents/{id}/apps/{app_id}', { params: { path: { id, app_id: app } } }));
    },
  };

  /** API keys. Needs a person's session token. */
  readonly keys = {
    /** Your keys and your orgs', revoked ones included. Never the secrets. */
    list: async (): Promise<ApiKey[]> => {
      const data = await ok(await this.#api.GET('/v1/keys'));
      return data.keys.map(decodeApiKey);
    },
    /** A new key. Its `secret` is shown once. */
    create: async (options: CreateKeyOptions): Promise<CreatedKey> => {
      const data = await ok(
        await this.#api.POST('/v1/keys', {
          body: {
            name: options.name,
            scopes: [...options.scopes],
            ...(options.expiresInDays === undefined ? {} : { expires_in_days: options.expiresInDays }),
            ...(options.orgId === undefined ? {} : { org_id: options.orgId }),
          },
        }),
      );
      return decodeCreatedKey(data);
    },
    revoke: async (id: ApiKeyId): Promise<void> => {
      await ok(await this.#api.DELETE('/v1/keys/{id}', { params: { path: { id } } }));
    },
  };

  /** Apps (owned OAuth clients). Needs a person's session token. */
  readonly apps = {
    list: async (): Promise<App[]> => {
      const data = await ok(await this.#api.GET('/v1/apps'));
      return data.apps.map(decodeApp);
    },
    get: async (id: AppId): Promise<App> =>
      decodeApp(await ok(await this.#api.GET('/v1/apps/{id}', { params: { path: { id } } }))),
    /** A new app. A confidential one comes with its `client_secret`, shown once. */
    create: async (options: CreateAppOptions): Promise<AppCreated> => {
      const data = await ok(
        await this.#api.POST('/v1/apps', {
          body: {
            name: options.name,
            redirect_uris: [...options.redirectUris],
            allowed_scopes: [...options.allowedScopes],
            confidential: options.confidential,
            ...(options.orgId === undefined ? {} : { org_id: options.orgId }),
          },
        }),
      );
      return decodeAppCreated(data);
    },
    /** What is given replaces what is there. */
    update: async (id: AppId, options: UpdateAppOptions): Promise<App> => {
      const data = await ok(
        await this.#api.PATCH('/v1/apps/{id}', {
          params: { path: { id } },
          body: {
            ...(options.name === undefined ? {} : { name: options.name }),
            ...(options.redirectUris === undefined ? {} : { redirect_uris: [...options.redirectUris] }),
            ...(options.allowedScopes === undefined ? {} : { allowed_scopes: [...options.allowedScopes] }),
          },
        }),
      );
      return decodeApp(data);
    },
    /** Delete an app: every connection ends and its tokens stop working. */
    delete: async (id: AppId): Promise<void> => {
      await ok(await this.#api.DELETE('/v1/apps/{id}', { params: { path: { id } } }));
    },
    /** A new secret for a confidential app; the old one stops at once. */
    rotateSecret: async (id: AppId): Promise<AppCreated> =>
      decodeAppCreated(await ok(await this.#api.POST('/v1/apps/{id}/secret', { params: { path: { id } } }))),
  };
}

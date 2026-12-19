export type Environment = 'production' | 'staging' | 'local';

export interface Endpoints {
  /** REST origin. Paths in the contract start with `/v1`. */
  readonly api: string;
  /** Realtime socket URL. */
  readonly socket: string;
}

export const ENDPOINTS: Readonly<Record<Environment, Endpoints>> = {
  production: { api: 'https://api.cortadis.com', socket: 'wss://ws.cortadis.com/v1/socket' },
  staging: { api: 'https://api.cortadis.dev', socket: 'wss://wss.cortadis.dev/v1/socket' },
  local: { api: 'http://localhost:8090', socket: 'ws://localhost:8091/v1/socket' },
};

/** Accepts `https://api.cortadis.com` or `https://api.cortadis.com/v1`. */
export function apiOrigin(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Exponential backoff with full jitter, capped. `attempt` starts at 0. */
export function backoff(attempt: number, initialMs: number, maxMs: number, random = Math.random): number {
  const ceiling = Math.min(maxMs, initialMs * 2 ** attempt);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

/** A random idempotency key (`client_id`). */
export function newClientId(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return 'sdk_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

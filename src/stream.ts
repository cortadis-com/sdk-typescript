// Streamed replies: one text message that grows as chunks arrive, then is finished.
// Readers see each change as an `edited` socket frame.
//
// Writes go out one at a time, in order. Chunks that arrive while a write is in flight
// are sent together in the next one. An `append` that fails is not repeated as an
// append (it may have landed); the next write replaces the whole text instead, which is
// safe to repeat.

import { newClientId } from './env.js';
import { CortadisError, isRetryable } from './errors.js';
import type { MessageId } from './ids.js';
import type { MessagePatch } from './types.js';

/** How a stream reaches the server: REST, the socket, or a mix (the Agent's). */
export interface StreamTransport {
  /**
   * Posts the text message. `streaming` false posts a finished one. `clientId` is the
   * idempotency key: a retry with it never posts twice.
   */
  start(text: string, streaming: boolean, clientId: string): Promise<MessageId>;
  update(id: MessageId, patch: MessagePatch): Promise<void>;
}

/** A reply being written. Get one from `ctx.reply.stream()` or `client.messages.stream()`. */
export class ReplyStream {
  readonly #transport: StreamTransport;
  readonly #clientId = newClientId();
  #text = '';
  /** How much of `#text` the server has. */
  #sent = 0;
  /** The server's text may differ from ours (a failed append, or `set`): send it whole. */
  #resync = false;
  #finishing = false;
  #finished = false;
  #id: MessageId | undefined;
  #chain: Promise<void> = Promise.resolve();

  constructor(transport: StreamTransport) {
    this.#transport = transport;
  }

  /** The message's ID, once its first text was posted. */
  get id(): MessageId | undefined {
    return this.#id;
  }

  /** Everything written so far. */
  get text(): string {
    return this.#text;
  }

  /** True once `finish()` went through. */
  get finished(): boolean {
    return this.#finished;
  }

  /** Adds to the end. Resolves once the chunk (or a later write carrying it) is stored. */
  append(chunk: string): Promise<void> {
    this.#assertOpen();
    this.#text += chunk;
    return this.#flush();
  }

  /** Replaces the whole text. */
  set(text: string): Promise<void> {
    this.#assertOpen();
    this.#text = text;
    this.#resync = true;
    return this.#flush();
  }

  /**
   * Finishes the message, optionally replacing its text first. Resolves with its ID, or
   * undefined when no text was ever written (nothing was posted).
   */
  async finish(text?: string): Promise<MessageId | undefined> {
    if (this.#finished) return this.#id;
    if (text !== undefined) {
      this.#text = text;
      this.#resync = true;
    }
    this.#finishing = true;
    await this.#flush();
    return this.#id;
  }

  #assertOpen(): void {
    if (this.#finishing) throw new CortadisError({ code: 'invalid', message: 'the stream is finished', status: 0 });
  }

  #flush(): Promise<void> {
    const next = this.#chain.then(() => this.#write());
    this.#chain = next.catch(() => undefined);
    return next;
  }

  async #write(): Promise<void> {
    if (this.#finished) return;
    const text = this.#text;
    const done = this.#finishing;
    if (this.#id === undefined) {
      // The server refuses blank text, so the message starts with the first real chunk.
      if (text.trim() === '') return;
      this.#id = await this.#transport.start(text, !done, this.#clientId);
      this.#sent = text.length;
      this.#resync = false;
      if (done) this.#finished = true;
      return;
    }
    const tail = text.slice(this.#sent);
    if (!this.#resync && tail === '' && !done) return;
    const patch: MessagePatch = this.#resync
      ? { text, done }
      : tail === ''
        ? { done: true }
        : { append: tail, done };
    try {
      await this.#transport.update(this.#id, patch);
    } catch (error) {
      if (!isRetryable(error)) {
        this.#resync = true;
        throw error;
      }
      // Lost on the way (a dropped socket, a 5xx): send the whole text, which is safe
      // to repeat, once more. The transport picks REST if the socket is down.
      await this.#transport.update(this.#id, { text, done });
    }
    this.#sent = text.length;
    this.#resync = false;
    if (done) this.#finished = true;
  }
}

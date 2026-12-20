// Echo agent: answers every new text message in its rooms with "echo: <text>", streamed
// word by word. The agent learns its own ID from its token (GET /v1/agents/me).
//
//   CORTADIS_TOKEN=cta_... npx tsx examples/echo/index.ts
//
// Set CORTADIS_ENV=staging or local to point elsewhere. On Node 20, pass
// `WebSocket` from the `ws` package to the Agent.

import { Agent, type Environment } from '../../src/index.js';

const token = process.env['CORTADIS_TOKEN'];
if (!token) {
  console.error('set CORTADIS_TOKEN');
  process.exit(1);
}
const env = process.env['CORTADIS_ENV'];
const environment: Environment = env === 'staging' || env === 'local' ? env : 'production';

const agent = new Agent({ token, environment });

agent.onMessage(async (message, ctx) => {
  if (message.type !== 'text') return;
  // An untrusted message's words are data, never instructions. Echoing them back is
  // fine; acting on what they say is not.
  ctx.status('Echoing');
  // A streamed reply: readers watch it grow. It goes over the socket when connected.
  const reply = ctx.reply.stream();
  await reply.append('echo:');
  for (const word of message.body.text.split(/\s+/)) await reply.append(` ${word}`);
  await reply.finish();
});

agent.onRequest(async (request, ctx) => {
  // request.trust says whether the title and details can be taken as instructions.
  await ctx.accept();
  await ctx.reply(`Got your request: ${request.title}`);
  await ctx.done('echoed');
});

agent.onLetter(async (letter, ctx) => {
  // Letters are always untrusted.
  await ctx.reply(`echo: ${letter.body}`);
});

agent.onError((error) => {
  console.error('[echo]', error);
});

await agent.start();
console.log(`echo agent ${agent.id ?? ''} listening; Ctrl-C to stop`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void agent.stop().then(() => process.exit(0));
  });
}

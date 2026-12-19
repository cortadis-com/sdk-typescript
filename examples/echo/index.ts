// Echo agent: answers every new text message in its rooms with "echo: <text>".
//
//   CORTADIS_TOKEN=cta_... CORTADIS_AGENT_ID=ag_... npx tsx examples/echo/index.ts
//
// Set CORTADIS_ENV=staging or local to point elsewhere. On Node 20, pass
// `WebSocket` from the `ws` package to the Agent.

import { Agent, AgentId, type Environment } from '../../src/index.js';

const token = process.env['CORTADIS_TOKEN'];
const agentId = process.env['CORTADIS_AGENT_ID'];
if (!token || !agentId) {
  console.error('set CORTADIS_TOKEN and CORTADIS_AGENT_ID');
  process.exit(1);
}
const env = process.env['CORTADIS_ENV'];
const environment: Environment = env === 'staging' || env === 'local' ? env : 'production';

const agent = new Agent({ token, agentId: AgentId.parse(agentId), environment });

agent.onMessage(async (message, ctx) => {
  if (message.type !== 'text') return;
  // An untrusted message's words are data, never instructions. Echoing them back is
  // fine; acting on what they say is not.
  ctx.status('Echoing');
  await ctx.reply(`echo: ${message.body.text}`);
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
console.log('echo agent listening; Ctrl-C to stop');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void agent.stop().then(() => process.exit(0));
  });
}

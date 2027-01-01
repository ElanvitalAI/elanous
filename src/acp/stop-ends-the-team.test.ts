import { expect, test } from 'bun:test';
import * as acp from '@agentclientprotocol/sdk';
import { openTeamRun } from '../kit/team-run/run.js';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { runAcpServer } from './server.js';
import type { AcpConnectionHandler, AcpTransportServer } from './transport/index.js';

for (const [how, words] of [['the stop button', null], ['«멈춰» while the answer runs', '멈춰!'], ['another sentence', '버스가 멈춰 있어']] as const) test(`${how}: the team of this chat, and no other`, async () => {
  const bridge = createInProcessAcpBridge(), stop = new AbortController();
  const close = async () => { try { await bridge.a.writable.close(); } catch {} };
  let started!: () => void, finish!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; }), hold = new Promise<void>(resolve => { finish = resolve; });
  const server = runAcpServer({ shutdownSignal: stop.signal,
    transportFactory: async (onConnection: AcpConnectionHandler): Promise<AcpTransportServer> => {
      void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'team-test', close });
      return { kind: 'in-process', address: 'test://team', close };
    },
    runTurn: async () => { started(); await hold; } });
  const client = acp.client({ name: 'team-test' })
    .onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  const runs: { end(): void }[] = [];
  try {
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: process.cwd(), mcpServers: [] });
    const team = (chat: string) => { const run = openTeamRun({ id: `run-${chat}`, chat }); let on = true; run.add({ id: 'one', name: 'one', running: () => on, stop() { on = false; } }); runs.push(run); return { run, on: () => on }; };
    const mine = team(sessionId), other = team(`${sessionId}-other`);
    const first = client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'hello' }] });
    await ready;
    let second: Promise<unknown> = Promise.resolve();
    if (words === null) await client.agent.notify(acp.methods.agent.session.cancel, { sessionId });
    else second = client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: words }] });
    await new Promise(resolve => setTimeout(resolve, 200)); // source: the message has reached the server in the same process
    expect(mine.on()).toBe(how === 'another sentence');
    expect(other.on()).toBe(true);
    finish();
    await first; await second;
  } finally { for (const run of runs) run.end(); finish(); stop.abort(); await server; }
});

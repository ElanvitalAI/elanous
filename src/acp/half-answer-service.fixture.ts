// Child process only: a service in the middle of an answer. The test ends this process, as an update of the desktop app does.
import { spyOn } from 'bun:test';
import * as acp from '@agentclientprotocol/sdk';
import * as coreTurn from '../core-turn/run-core-turn.js';
import { DaemonSessionHistory } from '../boot/daemon-runtime.js';
import { wireDaemonHistoryToStore } from '../nexus/api/session-history-mirror.js';
import { handlePromptStreamPost } from '../nexus/api/meta-api.js';
import { loadSession } from '../session/index.js';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { runAcpServer } from './server.js';

const [sessionId, road] = [process.argv[2]!, process.argv[3]!];
const write = async (push: (piece: string, full: string) => unknown): Promise<never> => {
  for (let n = 1, full = ''; ; n += 1) {
    full += `${n} `;
    await push(`${n} `, full);
    console.log(`wrote ${n}`);
    await Bun.sleep(20); // wait-reason: an answer comes piece by piece
  }
};

if (road === 'http') {
  spyOn(coreTurn, 'runCoreTurn').mockImplementation(async ctx => write((piece, full) => ctx.callbacks!.onText!(piece, full)));
  const history = new DaemonSessionHistory();
  wireDaemonHistoryToStore(history);
  await (await handlePromptStreamPost(new Request('http://test/v1/prompt/stream', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId, userText: 'question' }) }), { noAuth: true, history })).text();
} else {
  const bridge = createInProcessAcpBridge();
  void runAcpServer({ hasSession: id => loadSession(id) !== null, runTurn: async ({ push }) => write(push),
    transportFactory: async connect => { void connect({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'cut', close: async () => {} }); return { kind: 'in-process', address: 'test://cut', close: async () => {} }; } });
  const client = acp.client({ name: 'cut' }).onRequest(acp.methods.client.session.requestPermission, async () => ({ outcome: { outcome: 'cancelled' as const } }))
    .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
  await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
  await client.agent.request(acp.methods.agent.session.load, { sessionId, cwd: process.cwd(), mcpServers: [] });
  await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'question' }] });
}

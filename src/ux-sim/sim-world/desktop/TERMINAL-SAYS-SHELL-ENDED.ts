// TERMINAL-SAYS-SHELL-ENDED (CEO 12-24) — a terminal whose shell ended says so.
//
// S: the page can show «[exit 3]», but nobody sent it: a shell that ended looked like one that hangs, and keys went nowhere.
// Q: does the page of a shell that ended by itself hear of it once, after the last output?
// A: a real shell behind the real server prints a line and ends with a code; the page gets the line, then the code, once. A
//    terminal the person closes says nothing.
import * as acp from '@agentclientprotocol/sdk';
import { parseElanousTermEnvelope } from '../../../acp/elanous-extensions.js';
import { runAcpServer } from '../../../acp/server.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-SAYS-SHELL-ENDED',
  title: 'A terminal whose shell ended by itself says so once, after its last output',
  async run(ctx) {
    const stop = new AbortController(); const bridge = createInProcessAcpBridge(); const cwd = ctx.universeRoot; const seen: string[] = [];
    const done = runAcpServer({
      extMethodAllowlist: ['terminal/'], shutdownSignal: stop.signal,
      transportFactory: async (connect) => {
        const close = async () => { try { await bridge.a.writable.close(); } catch { /* closed */ } };
        void Promise.resolve(connect({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'page', close })).catch(() => {});
        return { kind: 'in-process', address: 'shell-ended://', close };
      },
    });
    const page = acp.client({ name: 'page' }).onNotification(acp.methods.client.session.update, ({ params }) => {
      const u = params.update as { sessionUpdate: string; content?: { text?: string } };
      const env = u.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(u.content?.text ?? '') : null;
      if (env?.method === 'terminalOutput') seen.push(env.payload.data);
      if (env?.method === 'terminalExit') seen.push(`<end ${env.payload.terminalId} ${env.payload.code}>`);
    }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    try {
      await page.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
      const { sessionId } = await page.agent.request(acp.methods.agent.session.new, { cwd, mcpServers: [] });
      ctx.recorder.step('shell-ends');
      await page.agent.request('terminal/spawn', { sessionId, terminalId: 'ends', cwd, shell: '/bin/sh' });
      await page.agent.request('terminal/input', { sessionId, terminalId: 'ends', data: "printf 'LAST%s' -LINE; exit 3\r", peerId: 'page' });
      for (let i = 0; i < 250 && !seen.some((s) => s.startsWith('<end')); i++) await wait(20);
      await wait(100);
      const all = seen.join(''); const ends = all.match(/<end [^>]*>/g) ?? [];
      if (ends.join() !== '<end ends 3>') return fail('end-not-told-once', JSON.stringify(ends));
      if (!all.includes('LAST-LINE') || !all.endsWith('<end ends 3>')) return fail('end-before-last-output', all.slice(-200));
      ctx.recorder.step('person-closes');
      await page.agent.request('terminal/spawn', { sessionId, terminalId: 'closed', cwd, shell: '/bin/sh' });
      await page.agent.request('terminal/destroy', { sessionId, terminalId: 'closed' });
      await wait(500);
      return seen.some((s) => s.startsWith('<end closed')) ? fail('closing-was-told-as-an-end', seen.at(-1) ?? '') : { ok: true };
    } finally { page.close(); stop.abort(); await done; }
  },
}];

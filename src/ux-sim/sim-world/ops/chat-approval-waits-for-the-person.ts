// CHAT-APPROVAL-WAITS-FOR-THE-PERSON — drive the ACP door with a fake clock, brain and filesystem.
import * as acp from '@agentclientprotocol/sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAcpServer } from '../../../acp/server.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTransportServer } from '../../../acp/transport/index.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CHAT-APPROVAL-WAITS-FOR-THE-PERSON';
const html = '<!doctype html><html><body><h1>Cafe</h1></body></html>';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A person may answer late; scheduled work does not wait',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'chat-approval');
    const config = join(root, 'config');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'config.json'), '{}');
    setElanousConfigDir(config);
    resetUserConfig();
    const attendedPage = join(root, 'attended.html');
    const scheduledPage = join(root, 'scheduled.html');
    const bridge = createInProcessAcpBridge();
    const abort = new AbortController();
    const originalSetTimeout = globalThis.setTimeout;
    const timers: Array<() => void> = [];
    // Only deadlines on the approval timescale use the fake clock. Transport scheduling remains real.
    globalThis.setTimeout = ((callback: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (typeof callback === 'function' && typeof delay === 'number' && delay >= 60_000 && delay <= 300_000) {
        timers.push(() => callback(...args));
        return { unref() {} } as unknown as ReturnType<typeof setTimeout>;
      }
      return originalSetTimeout(callback, delay, ...args);
    }) as typeof setTimeout;
    const wait = () => new Promise<void>(resolve => originalSetTimeout(resolve, 20));
    let scheduled = false;
    let wroteBeforeAnswer = false;
    let answerSeen = false;
    let scheduledResult: unknown;
    let completed = false;
    let writes = 0;
    const server = runAcpServer({
      shutdownSignal: abort.signal,
      transportFactory: async onConnection => {
        void onConnection({ readable: bridge.a.readable, writable: bridge.a.writable, peerId: 'sim-approval', close: async () => { try { await bridge.a.writable.close(); } catch {} } });
        return { kind: 'in-process', address: 'test://sim-approval', close: async () => {} } as AcpTransportServer;
      },
      runTurn: async turn => {
        const path = scheduled ? scheduledPage : attendedPage;
        const dispatch = acpApprovalGatedDispatch(turn, async () => {
          if (!answerSeen) wroteBeforeAnswer = true;
          writes++;
          writeFileSync(path, html);
          return 'written';
        }, new AbortController().signal);
        const result = await dispatch('Write', { path }, { callId: scheduled ? 'scheduled' : 'attended' });
        if (scheduled) scheduledResult = result;
        else if (result === 'written') await turn.push('Page complete');
      },
    });
    const client = acp.client({ name: 'sim-approval' })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        if (JSON.stringify(params).includes('Page complete')) completed = true;
      })
      .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
        // The server schedules its deadline after sending this request. Let the transport deliver it first.
        await wait();
        for (const expire of timers.splice(0)) expire(); // fake clock advances past 60s to 300s
        await wait();
        if (scheduled) return await new Promise<never>(() => {});
        wroteBeforeAnswer ||= existsSync(attendedPage);
        answerSeen = true;
        const option = params.options.find(o => o.kind === 'allow_once');
        if (!option) throw new Error('approval option missing');
        return { outcome: { outcome: 'selected', optionId: option.optionId } };
      })
      .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    try {
      await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [] });
      await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'Build a cafe page' }], _meta: { elanous: { chatWidgets: true } } });
      if (wroteBeforeAnswer || !existsSync(attendedPage) || readFileSync(attendedPage, 'utf8') !== '<!doctype html><html><body><h1>Cafe</h1></body></html>' || !completed || writes !== 1)
        return simWorldFailure('five-minute approval did not write and complete the page exactly once after approval', id);
      ctx.recorder.event('chat.five-minute-approval', { pageWritten: true, completed: true, writes: 1 });
      scheduled = true;
      answerSeen = false;
      await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'Scheduled page' }], _meta: { input_source: { kind: 'scheduled' }, elanous: { chatWidgets: true } } });
      if (existsSync(scheduledPage) || writes !== 1 || !JSON.stringify(scheduledResult).includes('approval-away'))
        return simWorldFailure('scheduled work did not stop without writing', id);
      ctx.recorder.event('chat.scheduled-denied', { wrote: false, reason: 'away' });
      scheduledResult = undefined;
      await client.agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: 'Unattended page' }], _meta: { input_source: { kind: 'llm-tool' }, elanous: { chatWidgets: true } } });
      if (existsSync(scheduledPage) || writes !== 1 || !JSON.stringify(scheduledResult).includes('approval-timeout'))
        return simWorldFailure('unattended work did not time out without writing', id);
      ctx.recorder.event('chat.unattended-timeout', { wrote: false, timedOut: true });
      return { ok: true };
    } finally {
      abort.abort();
      try { await bridge.b.writable.close(); } catch {}
      try { await bridge.a.writable.close(); } catch {}
      await server;
      globalThis.setTimeout = originalSetTimeout;
      resetElanousConfigDir();
      resetUserConfig();
    }
  },
}];

// LAND-REPAIR-56024-SEEN — attended chat honors a person-set approval deadline and waits only when none is set.
import * as acp from '@agentclientprotocol/sdk';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAcpServer } from '../../../acp/server.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import type { AcpTransportServer } from '../../../acp/transport/index.js';
import { createInProcessAcpBridge } from '../../../tui-client/acp-transport-local.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'LAND-REPAIR-56024-SEEN';
const BOUNDED_TIMEOUT_MS = 120;
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Person-set approval deadline closes without running; unset deadline waits',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'repair-56024');
    const config = join(root, 'config');
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, 'config.json'), JSON.stringify({ acp: { toolApproval: { timeoutMs: BOUNDED_TIMEOUT_MS } } }));
    setElanousConfigDir(config);
    resetUserConfig();

    const timedOutFile = join(root, 'timed-out.txt');
    const attendedFile = join(root, 'attended.txt');
    const bridge = createInProcessAcpBridge();
    const abort = new AbortController();
    let mode: 'bounded' | 'unbounded' = 'bounded';
    let writes = 0;
    let boundedResult: unknown;
    let seenBoundedMeta: unknown;
    let seenUnboundedMeta: unknown;
    let wroteBeforeAnswer = false;

    const server = runAcpServer({
      shutdownSignal: abort.signal,
      transportFactory: async (onConnection) => {
        void onConnection({
          readable: bridge.a.readable,
          writable: bridge.a.writable,
          peerId: 'sim-56024',
          close: async () => { try { await bridge.a.writable.close(); } catch {} },
        });
        return { kind: 'in-process', address: 'test://sim-56024', close: async () => {} } as AcpTransportServer;
      },
      runTurn: async (turn) => {
        const target = mode === 'bounded' ? timedOutFile : attendedFile;
        const dispatch = acpApprovalGatedDispatch(turn, async () => {
          writes++;
          writeFileSync(target, 'ran');
          return 'written';
        }, new AbortController().signal);
        const result = await dispatch('Write', { path: target }, { callId: mode });
        if (mode === 'bounded') boundedResult = result;
      },
    });

    const client = acp.client({ name: 'sim-56024' })
      .onNotification(acp.methods.client.session.update, () => {})
      .onRequest(acp.methods.client.session.requestPermission, async ({ params }) => {
        const meta = (params._meta as { elanousApprovalTimeoutMs?: unknown } | undefined)?.elanousApprovalTimeoutMs;
        if (mode === 'bounded') {
          seenBoundedMeta = meta;
          // The server forwards the remaining deadline, so transport and scheduling can
          // shave a millisecond off the configured 120 ms. Any positive value up to the
          // configured cap still proves the person-set deadline reached this card.
          if (typeof meta !== 'number' || !Number.isSafeInteger(meta) || meta < 1 || meta > BOUNDED_TIMEOUT_MS) {
            return { outcome: { outcome: 'cancelled' } };
          }
          return await new Promise<never>(() => {});
        }
        seenUnboundedMeta = meta;
        await wait(200);
        wroteBeforeAnswer ||= existsSync(attendedFile);
        const option = params.options.find((o) => o.kind === 'allow_once');
        if (!option) throw new Error('allow_once missing');
        return { outcome: { outcome: 'selected', optionId: option.optionId } };
      })
      .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));

    try {
      await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
      const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: root, mcpServers: [] });

      await client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text: 'Run bounded' }],
        _meta: { elanous: { chatWidgets: true } },
      });
      if (typeof seenBoundedMeta !== 'number' || seenBoundedMeta < 1 || seenBoundedMeta > BOUNDED_TIMEOUT_MS
        || existsSync(timedOutFile) || writes !== 0 || !JSON.stringify(boundedResult).includes('approval-timeout')) {
        return simWorldFailure('person-set deadline did not time out without running the tool', id);
      }
      ctx.recorder.event('repair56024.bounded-timeout', { timeoutMs: BOUNDED_TIMEOUT_MS, writes });

      mode = 'unbounded';
      writeFileSync(join(config, 'config.json'), '{}');
      resetUserConfig();
      await client.agent.request(acp.methods.agent.session.prompt, {
        sessionId,
        prompt: [{ type: 'text', text: 'Run unbounded' }],
        _meta: { elanous: { chatWidgets: true } },
      });
      if (seenUnboundedMeta !== null || wroteBeforeAnswer || !existsSync(attendedFile) || Number(writes) !== 1) {
        return simWorldFailure('unbounded attended approval did not wait for the person', id);
      }
      ctx.recorder.event('repair56024.unbounded-waited', { timeoutMs: seenUnboundedMeta, writes });
      return { ok: true };
    } finally {
      abort.abort();
      try { await bridge.b.writable.close(); } catch {}
      try { await bridge.a.writable.close(); } catch {}
      await server;
      resetElanousConfigDir();
      resetUserConfig();
    }
  },
}];

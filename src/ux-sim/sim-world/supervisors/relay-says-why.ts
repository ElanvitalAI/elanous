import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy, type PoolAgent } from '../../../llm/acp-llm/pool.js';
import { disposeAcpLlmPools } from '../../../llm/acp-llm/pool-registry.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { startBrainRelay } from '../../../llm/brain-relay/serve.js';
import { LogStore, _resetDefaultLogStoreForTest, getDefaultLogStore } from '../../../mss/logging/log-store.js';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function parseData(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try { return JSON.parse(raw) as Record<string, unknown>; } catch { return {}; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELAY-SAYS-WHY',
    title: 'The HQ relay says why a worker stopped and why answers failed, and a burst of one reason raises an alarm',
    async run(ctx) {
      const previous = getElanousConfigDirOverride();
      const previousSource = getElanousConfigDirOverrideSource();
      setElanousConfigDir(ctx.universeRoot, 'flag');
      const expectedDb = join(effectiveInstanceRoot(), 'logs', 'logs.db');
      const curStore = getDefaultLogStore();
      if (curStore && curStore.path !== expectedDb) _resetDefaultLogStoreForTest();
      const token = 'relay-says-why-scene-token';
      let fakeNow = 1_700_000_000_000;
      let nextPid = 41000;

      // C1 + E2: real startBrainRelay + real makeAcpLlmProvider + real AcpLlmPool with fake PoolAgent.
      let failMode: 'deny-then-fail' | 'secret-leak' = 'deny-then-fail';
      let promptCalls = 0;
      const c1Pool = new AcpLlmPool(
        { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never },
        {
          now: () => fakeNow,
          policy: { ...defaultPoolPolicy(), maxWorkers: 1, startProbeMs: 5000, answerMs: 5000 },
          createAgent: (opts) => {
            const pid = nextPid++;
            const listeners = new Set<() => void>();
            return {
              alive: true,
              pid,
              start: async () => {},
              stop: async () => { for (const fn of listeners) fn(); },
              whenExited: () => new Promise<void>((r) => listeners.add(r)),
              getCapabilities: () => ({ loadSession: false, session: { resume: false, fork: false } }),
              newSession: async () => `sess-${pid}`,
              closeSession: async () => {},
              selectSessionModel: async () => {},
              setSessionConfigOption: async () => {},
              getSessionModels: () => ({ currentModelId: 'fake-model', availableModels: [{ modelId: 'fake-model', name: 'Fake Model' }] }),
              cancel: async () => {},
              prompt: async (_sid: unknown, _blocks: unknown, onUpdate?: (u: unknown) => void) => {
                promptCalls++;
                if (failMode === 'deny-then-fail') {
                  if (promptCalls === 1 && opts.permissionApprover) {
                    const allowed = await opts.permissionApprover({ kind: 'execute', title: 'bash rm -rf', rawInput: {} } as never);
                    if (!allowed) {
                      return { stopReason: 'end_turn' };
                    }
                  }
                  onUpdate?.({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } } as never);
                  throw new Error('upstream-crash-after-reask');
                }
                throw new Error('auth failed for alice.secret@example.com account=vip-acct-99 key sk-ant-api03-secretkey1234567890');
              },
            } as unknown as PoolAgent;
          },
        },
      );

      let live: Awaited<ReturnType<typeof startBrainRelay>> | undefined;
      try {
        live = await startBrainRelay({
          hostname: '127.0.0.1',
          port: 0,
          token,
          allowLoopback: true,
          advertise: null,
          provider: () => makeAcpLlmProvider('agy', { pool: c1Pool, installed: () => true }),
        });

        const sendRelay = async (id: string) => {
          const res = await fetch(`${live!.url}/v1/brain/relay`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify({
              capsule: `cap-${id}`,
              sessionId: `ses-${id}`,
              backend: 'agy',
              messages: [{ role: 'user', content: 'hi' }],
            }),
          });
          await res.text();
          return res.status;
        };

        // Trigger denied tool + reask + failure
        failMode = 'deny-then-fail';
        const s1 = await sendRelay('c1-1');
        if (s1 !== 200) return simWorldFailure(`C1 relay returned HTTP ${s1}`, `HTTP ${s1}`);

        // Trigger E2 secret/account leak in failure reason
        failMode = 'secret-leak';
        const s2 = await sendRelay('e2-1');
        if (s2 !== 200) return simWorldFailure(`E2 relay returned HTTP ${s2}`, `HTTP ${s2}`);

        await c1Pool.dispose();
      } finally {
        live?.stop();
        await disposeAcpLlmPools();
      }

      // C2: 10+ failures of one reason within 1 minute raise exactly 1 alarm naming reason and count (in logs.db + msg.db).
      const c2Pool = new AcpLlmPool(
        { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never },
        {
          now: () => fakeNow,
          policy: { ...defaultPoolPolicy(), maxWorkers: 1, startProbeMs: 5000, answerMs: 5000, cooldownMs: { ...defaultPoolPolicy().cooldownMs, quota: 60_000 } },
          createAgent: () => {
            const listeners = new Set<() => void>();
            return {
              alive: true,
              pid: nextPid++,
              start: async () => {},
              stop: async () => { for (const fn of listeners) fn(); },
              whenExited: () => new Promise<void>((r) => listeners.add(r)),
              getCapabilities: () => ({ loadSession: false, session: { resume: false, fork: false } }),
              newSession: async () => 'sess-c2',
              closeSession: async () => {},
              selectSessionModel: async () => {},
              setSessionConfigOption: async () => {},
              getSessionModels: () => [],
              cancel: async () => {},
              prompt: async () => { throw new Error('gemini capacity exhausted'); },
            } as unknown as PoolAgent;
          },
        },
      );
      const c2Provider = makeAcpLlmProvider('agy', { pool: c2Pool, installed: () => true });
      for (let i = 0; i < 12; i++) {
        fakeNow += 1000;
        try {
          for await (const _ev of c2Provider.streamChat!([{ role: 'user', content: 'hi' }], {})) { /* drain */ }
        } catch { /* expected */ }
      }
      await c2Pool.dispose();

      // E1: 10 failures spread over an hour (6 min apart) raise 0 alarms.
      const e1Alarms: Array<{ reason: string; count: number }> = [];
      let e1Now = 1_700_100_000_000;
      const e1Pool = new AcpLlmPool(
        { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never },
        {
          now: () => e1Now,
          policy: { ...defaultPoolPolicy(), maxWorkers: 1, startProbeMs: 5000, answerMs: 5000 },
          onBurstAlarm: (a) => e1Alarms.push({ reason: a.reason, count: a.count }),
          createAgent: () => {
            const listeners = new Set<() => void>();
            return {
              alive: true,
              pid: nextPid++,
              start: async () => {},
              stop: async () => { for (const fn of listeners) fn(); },
              whenExited: () => new Promise<void>((r) => listeners.add(r)),
              getCapabilities: () => ({ loadSession: false, session: { resume: false, fork: false } }),
              newSession: async () => 'sess-e1',
              closeSession: async () => {},
              selectSessionModel: async () => {},
              setSessionConfigOption: async () => {},
              getSessionModels: () => [],
              cancel: async () => {},
              prompt: async () => { throw new Error('spread-out-failure'); },
            } as unknown as PoolAgent;
          },
        },
      );
      const e1Provider = makeAcpLlmProvider('agy', { pool: e1Pool, installed: () => true });
      for (let i = 0; i < 10; i++) {
        e1Now += 360_000; // 6 minutes apart
        try {
          for await (const _ev of e1Provider.streamChat!([{ role: 'user', content: 'hi' }], {})) { /* drain */ }
        } catch { /* expected */ }
      }
      await e1Pool.dispose();
      if (e1Alarms.length !== 0) {
        return simWorldFailure('E1 spread-over-hour raised an alarm', JSON.stringify(e1Alarms));
      }

      // U1: One slow start refuses 100 answers within a minute, 15 times in one day -> 15 alarms (1 per burst).
      const u1Alarms: Array<{ reason: string; count: number }> = [];
      let u1Now = 1_700_200_000_000;
      const u1Pool = new AcpLlmPool(
        { ...ACP_LLM_BACKENDS.agy, spec: async () => ({ id: 'agy', command: 'true', args: [] }) as never },
        {
          now: () => u1Now,
          policy: { ...defaultPoolPolicy(), maxWorkers: 1, startProbeMs: 5000, answerMs: 5000, cooldownMs: { ...defaultPoolPolicy().cooldownMs, handshake_hang: 60_000 } },
          onBurstAlarm: (a) => u1Alarms.push({ reason: a.reason, count: a.count }),
          createAgent: () => ({
            alive: true,
            pid: nextPid++,
            start: async () => { throw new Error('ACP handshake timed out'); },
            stop: async () => {},
            whenExited: () => Promise.resolve(),
          } as unknown as PoolAgent),
        },
      );
      const u1Provider = makeAcpLlmProvider('agy', { pool: u1Pool, installed: () => true });
      for (let burst = 0; burst < 15; burst++) {
        for (let i = 0; i < 100; i++) {
          u1Now += 200; // 100 calls within 20s (< 1 minute)
          try {
            for await (const _ev of u1Provider.streamChat!([{ role: 'user', content: 'hi' }], {})) { /* drain */ }
          } catch { /* expected */ }
        }
        u1Now += 3_600_000; // 1 hour until next burst
      }
      await u1Pool.dispose();
      if (u1Alarms.length !== 15) {
        return simWorldFailure(`U1 expected 15 alarms for 15 bursts, got ${u1Alarms.length}`, JSON.stringify(u1Alarms));
      }

      debug.flush();
      const dbPath = join(effectiveInstanceRoot(), 'logs', 'logs.db');
      const store = LogStore.openReadOnly(dbPath);
      try {
        const rows = store.query({ categories: ['llm.acp'], limit: 2000 });
        const byEvent = (ev: string) => rows.filter((r) => r.event === ev);

        const starts = byEvent('worker-start');
        const stops = byEvent('worker-stop');
        const denied = byEvent('permission-refused');
        const reasked = byEvent('reask-after-deny');
        const failed = byEvent('call-failed');
        const burstAlarms = byEvent('failure-burst-alarm').filter((r) => parseData(r.data).reason === 'gemini capacity exhausted');

        if (starts.length === 0 || stops.length === 0 || denied.length === 0 || reasked.length === 0 || failed.length === 0) {
          return simWorldFailure(
            'C1 missing llm.acp log events in logs.db',
            JSON.stringify({ starts: starts.length, stops: stops.length, denied: denied.length, reasked: reasked.length, failed: failed.length }),
          );
        }
        if (burstAlarms.length !== 1 || parseData(burstAlarms[0]!.data).count !== 10) {
          return simWorldFailure('C2 expected 1 failure-burst-alarm with count=10 in logs.db', JSON.stringify(burstAlarms));
        }

        // Verify C1: reason, worker, and waitMs on every worker-start, worker-stop, and call-failed
        for (const r of [...starts, ...stops]) {
          const d = parseData(r.data);
          if (typeof d.reason !== 'string' || !d.reason || typeof d.worker !== 'number' || typeof d.waitMs !== 'number') {
            return simWorldFailure(`C1 ${r.event} missing reason/worker/waitMs`, r.data ?? '');
          }
        }
        for (const r of [...denied, ...reasked, ...failed]) {
          const d = parseData(r.data);
          if (typeof d.reason !== 'string' || !d.reason || !('worker' in d) || typeof d.waitMs !== 'number') {
            return simWorldFailure(`C1 ${r.event} missing reason/worker/waitMs`, r.data ?? '');
          }
        }

        // Verify E2: account name and API key never written in logs.db
        const allText = rows.map((r) => r.data ?? '').join('\n');
        if (allText.includes('alice.secret@example.com') || allText.includes('vip-acct-99') || allText.includes('secretkey1234567890')) {
          return simWorldFailure('E2 account name or secret key leaked into llm.acp logs', allText.slice(0, 400));
        }

        ctx.recorder.event('relay-says-why-verified', {
          starts: starts.length,
          stops: stops.length,
          denied: denied.length,
          reasked: reasked.length,
          failed: failed.length,
          c2Alarms: burstAlarms.length,
          e1Alarms: e1Alarms.length,
          u1Alarms: u1Alarms.length,
        });
      } finally {
        store.close();
      }

      // Verify GUARDIAN msg.db received the C2 burst alarm (while config/state dir is still active)
      try {
        const msgStore = openMsgStoreReadOnly();
        try {
          const msgs = msgStore.list('GUARDIAN', 0, 20);
          const hit = msgs.filter((m) => m.body.includes('gemini capacity exhausted') && m.body.includes('10 failures'));
          if (hit.length !== 1) {
            return simWorldFailure('C2 expected 1 GUARDIAN alarm message in msg.db', JSON.stringify(msgs.map((m) => m.body)));
          }
        } finally {
          msgStore.close();
        }
      } finally {
        if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
      }

      return { ok: true };
    },
  },
];

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hostname } from 'node:os';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { acceptSpotSignal } from '../../../worker/spot-park.js';
import { pregateKpiRow, submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-AB7C09C5168F722EBFA3-7178-PROOF',
  title: 'Recorded busy room capacity waits do not open a repair',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const job: Job = { schema: 1, key: 'capacity', kind: 'pregate-light', by: 'sim', params: {}, status: 'queued', attempt: 1, submittedAt: '2026-12-23T11:40:00.000Z', queuedAt: '2026-12-23T11:40:00.000Z', updatedAt: '2026-12-23T11:40:00.000Z' };
    const why = 'room-0, spot draining, spot-gcp-12231750-f76be89c busy (2 slots), spot-gcp-12231803-ad029f8b busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-1f9decdb busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
    // source: src/kit/gate-desk/verdict-wait.test.ts
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const verdict = lookAtVerdicts([job], { waiting: [{ key: 'capacity', kind: 'pregate-light', lane: 'pregate', why }] }, [{ lane: 'pregate' }], null, policy, new Date(start));
    ctx.recorder.event('recorded-capacity-verdict', verdict);
    if (verdict.steps[0]?.code !== 'no lane room' || verdict.steps[0]?.way !== 'gate-room-request' || verdict.steps[0]?.why !== why)
      return simWorldFailure(`recorded capacity verdict mismatch: ${JSON.stringify(verdict.steps)}`);

    const root = join(ctx.universeRoot, 'desk');
    mkdirSync(root, { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const registry = openTriggerRegistry(root);
      try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { registry.close(); }
      const store = liveDeskStore(root), kinds = loadJobKinds();
      submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1', head: 'a'.repeat(40) } }, start);
      const messages: string[] = [];
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start),
        tellServers: (body, key) => { messages.push(`${key} | ${body}`); return true; },
        boundary: { room: () => [], laneCap: () => null, launch: () => { throw new Error('no hosts can launch'); } } });
      // source: src/ux-sim/sim-world/supervisors/gate-body-end-to-verdict.ts
      const run = async (minutes: number) => (await tick({ stateRoot: root, nowMs: start + minutes * 60_000 })).summary as any;
      await run(0);
      const first = await run(20), second = await run(50), third = await run(80), later = await run(802);
      const inbox = failures(root);
      ctx.recorder.event('desk-ticks', { first: first.verdict, second: second.verdict, third: third.verdict, later: later.verdict, messages, inbox });
      if (first.verdict.steps[0]?.code !== 'no lane room' || first.verdict.results[0]?.way !== 'gate-room-request' || second.verdict.results[0]?.way !== 'closed-hosts-recheck' || third.verdict.results[0]?.way !== 'repair' || third.verdict.results[0]?.ok !== true || messages.length !== 1 || !messages[0]?.includes('1 checks wait for a server since 2026-12-23T12:00Z (80 min)') || inbox.length !== 0)
        return simWorldFailure(`desk wait mismatch: ${JSON.stringify({ first: first.verdict, second: second.verdict, third: third.verdict, later: later.verdict, messages, inbox })}`);
      const busyRoot = join(ctx.universeRoot, 'busy');
      const ledger = join(busyRoot, 'resources.jsonl');
      process.env.ELANOUS_STATE_DIR = busyRoot;
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      const hosts = ['spot-gcp-12231750-f76be89c', 'spot-gcp-12231803-ad029f8b', 'spot-gcp-12231850-928b91e4', 'spot-gcp-12240239-136c5c70', 'spot-gcp-12240339-1f9decdb', 'spot-gcp-12240339-c86b76f4'];
      for (const host of [...hosts, 'spot-draining']) {
        const result = writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'synthetic test' }, { ledgerPath: ledger, now: new Date(start) });
        if (result.result !== 'applied') return simWorldFailure(`host fixture refused: ${JSON.stringify(result)}`);
      }
      resetResourceFactsCache();
      const busyRegistry = openTriggerRegistry(busyRoot);
      try { registerTrigger(busyRegistry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { busyRegistry.close(); }
      const busyStore = liveDeskStore(busyRoot);
      // source: graphs/policies/job-kinds.yaml; the recording says two slots per server.
      for (const [i, host] of hosts.entries()) for (let slot = 0; slot < 2; slot++) {
        const { job: running } = submit(busyStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(100 + i * 2 + slot), head: (i * 2 + slot).toString(16).padStart(40, 'b') } }, start);
        busyStore.write({ ...running, status: 'running', host, runner: { host: hostname(), pid: process.pid }, startedAt: new Date(start).toISOString(), remoteRun: { id: `running-${i}-${slot}`, delta: null, transport: 'pull' } });
      }
      const { job: queued } = submit(busyStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '999', head: 'c'.repeat(40) } }, start);
      acceptSpotSignal(busyRoot, 'spot-draining', 'rebalance', new Date(start).toISOString(), start, () => {}, () => {});
      const busyMessages: string[] = [];
      const busyTick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), tellServers: (body, key) => { busyMessages.push(`${key} | ${body}`); return true; },
        boundary: { room: () => [...hosts.map(host => ({ host, free: 2, slotCap: 2 })), { host: 'spot-draining', free: 2, slotCap: 2 }], laneCap: () => null, launch: () => { throw new Error('busy hosts cannot launch'); } } });
      const busyRun = async (minutes: number) => (await busyTick({ stateRoot: busyRoot, nowMs: start + minutes * 60_000 })).summary as any;
      const busy = await busyRun(20), busySecond = await busyRun(50), busyThird = await busyRun(80), busyLater = await busyRun(802);
      const busyFailures = failures(busyRoot);
      const observed = busy.dispatch.waiting.find((item: { key: string }) => item.key === queued.key);
      ctx.recorder.event('desk-busy', { dispatch: busy.dispatch, first: busy.verdict, second: busySecond.verdict, third: busyThird.verdict, later: busyLater.verdict, busyMessages, busyFailures });
      if (busy.dispatch.running !== 12 || busy.dispatch.launched.length !== 0 || !observed?.why.includes('spot-draining: spot draining') || !observed.why.includes('room-0') || hosts.some(host => !observed.why.includes(`${host} busy (2 slots)`)) || observed.code !== 'no lane room' || busy.verdict.steps[0]?.way !== 'gate-room-request' || busySecond.verdict.results[0]?.way !== 'closed-hosts-recheck' || busyThird.verdict.results[0]?.way !== 'repair' || busyThird.verdict.results[0]?.ok !== true || busyMessages.length !== 1 || busyFailures.length !== 0 || busyStore.read(queued.key)?.status !== 'queued')
        return simWorldFailure(`busy desk mismatch: ${JSON.stringify({ observed, first: busy.verdict, second: busySecond.verdict, third: busyThird.verdict, later: busyLater.verdict, busyMessages, busyFailures })}`);
      return { ok: true };
    } finally {
      resetResourceFactsCache();
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];

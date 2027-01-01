import { join } from 'node:path';
import { hostname } from 'node:os';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-0C44C91D29E693371B40-6769-PROOF',
  title: 'Recorded busy spots enter the capacity recovery path',
  async run(ctx) {
    const start = Date.parse('2026-12-23T12:00:00Z');
    const root = join(ctx.universeRoot, 'tick');
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const registry = openTriggerRegistry(root);
      try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { registry.close(); }
      const desk = liveDeskStore(root);
      const kinds = loadJobKinds();
      const spots = ['spot-gcp-12231750-f76be89c', 'spot-gcp-12231803-ad029f8b', 'spot-gcp-12231850-928b91e4'];
      const hosts = ['room-zero', 'avoided', 'spot-draining', ...spots];
      for (const host of hosts) writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'recorded recovery fixture' }, { ledgerPath: process.env.RESOURCE_FACTS_LEDGER, now: new Date(start) });
      resetResourceFactsCache();
      for (const [i, host] of spots.entries()) {
        // source: FU-RECOVERY-0C44C91D29E693371B40-6769 recorded gate-verdict state
        for (let slot = 0; slot < 2; slot++) {
          const occupant = submit(desk, kinds, { kind: 'main-suite', by: 'sim', params: { night: '2026-12-23', piece: `${i}-${slot}` } }, start).job;
          desk.write({ ...occupant, status: 'running', host, startedAt: new Date(start).toISOString(), runner: { host: hostname(), pid: process.pid }, remoteRun: { id: `sim-${i}-${slot}`, delta: null } });
        }
      }
      submit(desk, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'b'.repeat(40), avoid_hosts: 'avoided', avoid_log: 'avoided,avoided' } }, start);
      const said: string[] = [];
      const boundary = { room: () => hosts.map((host) => ({ host, free: host === 'room-zero' ? 0 : 2, slotCap: 2, warm: true, head: 'a'.repeat(40) })), laneCap: () => null, launch: () => { throw new Error('no host can launch'); }, spotSignal: (host: string) => host === 'spot-draining' ? 'rebalance' as const : null };
      const tick = gateDeskScaleWith({ tellServers: (body, key) => { said.push(`${key} | ${body}`); return true; }, mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), boundary });
      // source: src/ux-sim/sim-world/supervisors/gate-body-end-to-verdict.ts (desk tick schedule)
      const run = async (minutes: number) => (await tick({ stateRoot: root, nowMs: start + minutes * 60000 })).summary as any;
      await run(0);
      const request = await run(20), repeated = await run(20), recheck = await run(50);
      const pendingRegistry = openTriggerRegistry(root);
      const pending = pendingRegistry.query("SELECT status, attempt, run_id FROM graph_trigger_fires WHERE graph_id = 'host-readiness'").get() as { status: string; attempt: number; run_id: string | null } | null;
      pendingRegistry.close();
      const notification = await run(80);
      const recordedFailures = failures(root);
      const occupied = spots.map((host) => desk.open().filter((job) => job.status === 'running' && job.host === host).length);
      const actualWhy = request.verdict.steps[0]?.why;
      const expectedWhy = 'avoided: avoided, room-zero: room-0 (available 0, need 1), spot-draining: spot draining, spot-gcp-12231750-f76be89c: room-0 (available 0, need 1), spot-gcp-12231803-ad029f8b: room-0 (available 0, need 1), spot-gcp-12231850-928b91e4: room-0 (available 0, need 1)';
      ctx.recorder.event('recorded-gate-verdict', { occupied, request: request.verdict, repeated: repeated.verdict, recheck: recheck.verdict, pending, notification: notification.verdict, said, recordedFailures });
      if (JSON.stringify(occupied) !== '[2,2,2]' || actualWhy !== expectedWhy || request.verdict.steps[0]?.code !== 'no lane room' || request.verdict.results[0]?.way !== 'gate-room-request' || request.verdict.results[0]?.ok !== false || request.requested.length !== 0 || repeated.verdict.results.length !== 0 || recheck.verdict.results[0]?.way !== 'closed-hosts-recheck' || recheck.verdict.results[0]?.ok !== true || pending?.status !== 'retry-wait' || pending.attempt !== 0 || pending.run_id !== null || notification.verdict.results[0]?.way !== 'repair' || notification.verdict.results[0]?.ok !== true || said.length !== 1 || !said[0]?.includes('1 checks wait for a server since 2026-12-23T12:00Z (80 min)') || recordedFailures.length !== 0)
        return simWorldFailure(JSON.stringify({ occupied, request: request.verdict, repeated: repeated.verdict, recheck: recheck.verdict, pending, notification: notification.verdict, said, recordedFailures }), 'recorded desk tick recovery mismatch');
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
    return { ok: true };
  },
}];

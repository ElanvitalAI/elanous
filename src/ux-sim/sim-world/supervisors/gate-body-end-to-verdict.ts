import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pregateKpiRow, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-BODY-END-TO-VERDICT', title: 'Desk body end to first verdict',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'desk');
    mkdirSync(root, { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const start = Date.UTC(2026, 11, 23, 12);
      const store = liveDeskStore(root), kinds = loadJobKinds();
      const registry = openTriggerRegistry(root);
      try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { registry.close(); }
      for (let i = 0; i < 179; i++) submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(i + 1), head: i.toString(16).padStart(40, 'a') } }, start);
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start),
        boundary: { room: () => [], laneCap: () => 0, launch: () => { throw new Error('zero room cannot launch'); } } });
      const run = async (minutes: number) => (await tick({ stateRoot: root, nowMs: start + minutes * 60_000 })).summary as any;
      const first = await run(20), second = await run(50), third = await run(80);
      const repairs = failures(root).filter(f => f.ref === 'gate-verdict:lane cap');
      ctx.recorder.event('verdict.zero-room', { first: first.verdict, second: second.verdict, third: third.verdict });
      if (first.kpi.body_end_to_verdict_min !== 20 || repairs.length !== 1 || third.verdict.results[0]?.way !== 'repair' || third.verdict.results[0]?.ok !== true || first.verdict.results[0]?.way !== 'gate-room-request' || first.verdict.steps[0]?.count !== 179 || first.verdict.steps[0]?.code !== 'lane cap' || !first.verdict.steps[0]?.why || second.verdict.results[0]?.way !== 'closed-hosts-recheck' || second.verdict.results[0]?.ok !== true || first.verdict.results[0]?.ok !== false || !first.verdict.results[0]?.why)
        return { ok: false, reason: 'zero-room steps or KPI mismatch', diff: JSON.stringify({ first: first.verdict, second: second.verdict, third: third.verdict }) };
      const noHostsRoot = join(ctx.universeRoot, 'no-hosts');
      const noHostsStore = liveDeskStore(noHostsRoot);
      const noHostsRegistry = openTriggerRegistry(noHostsRoot);
      try { registerTrigger(noHostsRegistry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(start) }); } finally { noHostsRegistry.close(); }
      for (let i = 0; i < 179; i++) submit(noHostsStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(i + 1), head: i.toString(16).padStart(40, 'a') } }, start);
      const noHostsTick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), boundary: { room: () => [], laneCap: () => null, launch: () => { throw new Error('zero room cannot launch'); } } });
      const noHostsRun = async (minutes: number) => (await noHostsTick({ stateRoot: noHostsRoot, nowMs: start + minutes * 60_000 })).summary as any;
      await noHostsRun(0); // The desk's ordinary initial tick starts the capacity hysteresis.
      const noHosts = await noHostsRun(20), noHostsNext = await noHostsRun(50);
      const pendingRegistry = openTriggerRegistry(noHostsRoot);
      const pendingRecheck = pendingRegistry.query("SELECT status, attempt, run_id FROM graph_trigger_fires WHERE graph_id = 'host-readiness'").get() as { status: string; attempt: number; run_id: string | null } | null;
      pendingRegistry.close();
      const noHostsRepair = await noHostsRun(80);
      ctx.recorder.event('verdict.no-hosts', { first: noHosts.verdict, second: noHostsNext.verdict, pendingRecheck, third: noHostsRepair.verdict });
      if (noHosts.kpi.body_end_to_verdict_min !== 20 || noHosts.verdict.steps[0]?.code !== 'no lane room' || noHosts.verdict.steps[0]?.count !== 179 || !noHosts.verdict.steps[0]?.why.includes('no room hosts') || noHosts.verdict.results[0]?.way !== 'gate-room-request' || noHosts.verdict.results[0]?.ok !== true || !noHosts.requested.length || pendingRecheck?.status !== 'retry-wait' || pendingRecheck.attempt !== 0 || pendingRecheck.run_id !== null || noHostsNext.verdict.results[0]?.way !== 'closed-hosts-recheck' || noHostsNext.verdict.results[0]?.ok !== true || noHostsRepair.verdict.results[0]?.way !== 'repair' || noHostsRepair.verdict.results[0]?.ok !== true || failures(noHostsRoot).filter(f => f.ref === 'gate-verdict:no lane room').length !== 1)
        return { ok: false, reason: 'uncapped no-hosts sequence mismatch', diff: JSON.stringify({ first: noHosts.verdict.results, second: noHostsNext.verdict.results, third: noHostsRepair.verdict.results }) };
      const brokenRoot = join(ctx.universeRoot, 'broken');
      const brokenStore = liveDeskStore(brokenRoot);
      const { job } = submit(brokenStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '999', head: 'b'.repeat(40) } }, start);
      brokenStore.write({ ...job, status: 'failed', endedAt: new Date(start + 60_000).toISOString(), result: { rc: 1, why: 'infra checkout' } });
      const infra = (await tick({ stateRoot: brokenRoot, nowMs: start + 20 * 60_000 })).summary as any;
      writeFileSync(join(brokenRoot, 'gate-desk', 'jobs', 'damaged.json'), '{');
      const unread = (await tick({ stateRoot: brokenRoot, nowMs: start + 21 * 60_000 })).summary as any;
      ctx.recorder.event('verdict.edge', { infra: infra.kpi.body_end_to_verdict_min, unread: unread.kpi.body_end_to_verdict_min, held: unread.verdict.row.held });
      if (infra.kpi.body_end_to_verdict_min !== null || unread.kpi.body_end_to_verdict_min !== null || unread.verdict.row.held !== null || unread.verdict.results.length !== 0)
        return { ok: false, reason: 'infra or unread treated as measured', diff: JSON.stringify({ infra: infra.verdict, unread: unread.verdict }) };
      const doneRoot = join(ctx.universeRoot, 'done');
      const doneStore = liveDeskStore(doneRoot);
      const { job: doneJob } = submit(doneStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '1000', head: 'c'.repeat(40) } }, start);
      doneStore.write({ ...doneJob, status: 'done', endedAt: new Date(start + 5 * 60_000).toISOString(), result: { rc: 0 } });
      const measured = (await tick({ stateRoot: doneRoot, nowMs: start + 5 * 60_000 })).summary as any;
      ctx.recorder.event('verdict.measured', { bodyEndToVerdictMin: measured.kpi?.body_end_to_verdict_min, verdict: measured.verdict });
      if (measured.kpi?.body_end_to_verdict_min !== 5 || measured.verdict?.results?.length !== 0)
        return { ok: false, reason: `expected body_end_to_verdict_min to be 5 with 0 steps (observed ${measured.kpi?.body_end_to_verdict_min}, results ${measured.verdict?.results?.length})`, diff: JSON.stringify({ kpi: measured.kpi, verdict: measured.verdict }) };
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    }
  },
}];

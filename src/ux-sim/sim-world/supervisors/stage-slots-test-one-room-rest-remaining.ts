// Drive the live desk pass with synthetic host measurements and real file-backed jobs.
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { laneRoomByHost, liveDeskStore, liveDispatch, liveRoom, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveLaneHosts, liveStageSlotsPolicy, readStageSignals, stageSignalsPath } from '../../../kit/stage-slots/live.js';
import { planStageCap, stageSignals } from '../../../kit/stage-slots/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STAGE-SLOTS-TEST-ONE-ROOM-REST-REMAINING',
  title: 'Closed pregate host losses do not shrink the global test cap',
  async run(ctx) {
    const now = Date.parse('2026-12-23T04:02:00Z');
    const root = join(ctx.universeRoot, 'one-room');
    const store = liveDeskStore(root), kinds = loadJobKinds();
    for (const [i, host, why] of [[1, 'hot', 'timeout'], [2, 'closed', 'overload'], [3, 'hot', 'timeout']] as const) {
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(i), head: String(i).repeat(40) } }, now - 60_000).job;
      store.write({ ...job, host, status: 'failed', endedAt: new Date(now - 1000).toISOString(), updatedAt: new Date(now - 1000).toISOString(), result: { rc: 1, why } });
    }
    submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '4', head: '4'.repeat(40) } }, now - 30_000);
    const skipped: Record<string, string> = {};
    const measured = laneRoomByHost([
      { host: 'hot', ok: true, why: '', capacity: null, active: 0, load1: 9, ncpu: 4 },
      { host: 'closed', ok: false, why: 'closed', capacity: null, active: 0, load1: 0, ncpu: 4 },
      { host: 'healthy', ok: true, why: '', capacity: null, active: 0, load1: 0, ncpu: 24 },
    ], 0.6, 0.8, () => 12, () => undefined, undefined, skipped, 'pregate');
    if (skipped.hot !== 'overloaded' || skipped.closed !== 'not-ready' || measured.length !== 1 || measured[0]?.host !== 'healthy')
      return simWorldFailure(JSON.stringify({ skipped, measured }), 'overload and closed hosts give zero room');
    const boundary = { room: (lane: string) => lane === 'pregate' ? [...measured, ...Object.keys(skipped).map(host => ({ host, free: 0 }))] : [], laneCap: () => 10, launch: () => 42 };
    liveDispatch(root, now, boundary);
    const rows = readStageSignals(stageSignalsPath(root));
    const signal = rows.at(-1) as { refused?: Record<string, number>; hostLoss?: Record<string, number> } | undefined;
    const plan = planStageCap({ now, stage: 'test', policy: liveStageSlotsPolicy().stages.test!, signals: stageSignals(rows, 'test'), current: 10, lastChangeAt: null, laneRoom: 12, ghShareLeft: null });
    ctx.recorder.event('one-room', { signal, cap: plan.cap, conflictRate: plan.conflictRate });
    if (signal?.hostLoss?.hot !== 2 || signal?.hostLoss?.closed !== 1 || signal.refused?.['pregate-timeout'] || signal.refused?.['host-overload'] || plan.cap !== 10 || plan.conflictRate !== null)
      return simWorldFailure(JSON.stringify({ signal, cap: plan.cap, conflictRate: plan.conflictRate }), 'closed hosts: 3 hostLoss, no conflict, cap 10');
    liveDispatch(root, now + 1000, boundary);
    const after = readStageSignals(stageSignalsPath(root)).at(-1) as { refused?: Record<string, number>; hostLoss?: Record<string, number> };
    if (after.hostLoss) return simWorldFailure(JSON.stringify(after), 'a second pass does not count the same loss twice');
    // The second pass uses the real live capacity provider with no queued pregate-light jobs: only the host measurements and launcher are fake.
    const liveRoot = join(ctx.universeRoot, 'live-provider');
    const ledger = join(liveRoot, 'world.jsonl');
    const oldLedger = process.env.RESOURCE_FACTS_LEDGER, oldPolicy = process.env.RESOURCE_FACTS_POLICY, oldState = process.env.ELANOUS_STATE_DIR;
    try {
      mkdirSync(liveRoot, { recursive: true });
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      process.env.RESOURCE_FACTS_POLICY = join(liveRoot, 'policy.json');
      process.env.ELANOUS_STATE_DIR = liveRoot;
      writeFileSync(process.env.RESOURCE_FACTS_POLICY, '{}');
      const liveNow = Date.now(), at = new Date(liveNow).toISOString();
      recordWorldEvents([
        ['sim-hot', 9, 'healthy'], ['sim-closed', 0, 'unhealthy'], ['sim-open', 0, 'healthy'],
      ].map(([host, load1, health]) => ({ event: 'world-actor' as const, at, by: 'sim', actor: {
        id: `host:${host}`, host: String(host), kind: 'host' as const, mode: 'owner' as const, registered: true,
        meta: { roles: ['gate'], health, ncpu: 4, load1, loadAt: at, factsAt: at,
          readiness: { verdict: 'ready', at, failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn'] } },
      } })), ledger);
      resetResourceFactsCache();
      const liveStore = liveDeskStore(liveRoot);
      for (const [i, host, why] of [[11, 'sim-hot', 'timeout'], [12, 'sim-closed', 'overload'], [13, 'sim-hot', 'overload'], [14, 'sim-closed', 'timeout']] as const) {
        const job = submit(liveStore, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(i), head: String(i % 10).repeat(40) } }, liveNow - 60_000).job;
        liveStore.write({ ...job, host, status: 'failed', endedAt: new Date(liveNow - 1000).toISOString(), updatedAt: new Date(liveNow - 1000).toISOString(), result: { rc: 1, why } });
      }
      const liveSkipped: Record<string, string> = {};
      const liveRoomRows = liveRoom('pregate', liveNow, liveRoot, liveStore, liveSkipped);
      if (liveSkipped['sim-hot'] !== 'overloaded' || liveSkipped['sim-closed'] !== 'not-ready' || liveRoomRows.some(row => row.host === 'sim-hot' || row.host === 'sim-closed') || !liveRoomRows.some(row => row.host === 'sim-open' && row.free > 0))
        return simWorldFailure(JSON.stringify({ liveSkipped, liveRoomRows, hosts: liveLaneHosts('pregate', liveNow).filter(h => h.host.startsWith('sim-')) }), 'live room excludes overloaded and closed hosts for their actual reasons');
      liveDispatch(liveRoot, liveNow, { launch: () => { throw new Error('unexpected launch'); } });
      const liveRows = readStageSignals(stageSignalsPath(liveRoot));
      const liveSignal = liveRows.at(-1) as { refused?: Record<string, number>; hostLoss?: Record<string, number> } | undefined;
      const livePlan = planStageCap({ now: liveNow, stage: 'test', policy: liveStageSlotsPolicy().stages.test!, signals: stageSignals(liveRows, 'test'), current: 10, lastChangeAt: null, laneRoom: 12, ghShareLeft: null });
      ctx.recorder.event('live-capacity-provider', { signal: liveSignal, cap: livePlan.cap, conflictRate: livePlan.conflictRate });
      if (liveSignal?.hostLoss?.['sim-hot'] !== 2 || liveSignal?.hostLoss?.['sim-closed'] !== 2 || liveSignal.refused?.['pregate-timeout'] || liveSignal.refused?.['host-overload'] || livePlan.cap !== 10 || livePlan.conflictRate !== null)
        return simWorldFailure(JSON.stringify({ signal: liveSignal, cap: livePlan.cap, conflictRate: livePlan.conflictRate }), 'live provider: 4 hostLoss, no conflict, cap 10');
    } finally {
      for (const [key, value] of [['RESOURCE_FACTS_LEDGER', oldLedger], ['RESOURCE_FACTS_POLICY', oldPolicy], ['ELANOUS_STATE_DIR', oldState]] as const) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      resetResourceFactsCache();
    }
    return { ok: true };
  },
}];

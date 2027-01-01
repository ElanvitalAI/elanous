import { hostname } from 'node:os';
import { mkdirSync } from 'node:fs';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { pregateKpiRow } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, deskRegistryHosts } from '../../../kit/gate-desk/live.js';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldScenarios as deskScenes } from './gate-body-end-to-verdict.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import type { Job } from '../../../kit/gate-desk/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-076FAC57226597A2FE66-7485-PROOF',
  title: 'Busy recorded hosts do not open a gate repair',
  async run(ctx) {
    const why = 'room-0, avoided, spot-gcp-12231803-ad029f8b busy (2 slots), spot-gcp-12231850-928b91e4 busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-1f9decdb busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots), spot-gcp-12252317-e54366a9 busy (2 slots)';
    const job: Job = { schema: 1, key: 'held', kind: 'pregate-light', by: 'sim', params: {}, status: 'queued', attempt: 1, submittedAt: '2026-12-23T12:00:00.000Z', queuedAt: '2026-12-23T12:00:00.000Z', updatedAt: '2026-12-23T12:00:00.000Z' };
    // source: #63689 — existing verdict flow test policy.
    const policy = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
    const observed = lookAtVerdicts([job], { waiting: [{ key: 'held', kind: 'pregate-light', lane: 'pregate', why }] }, [], null, policy, new Date('2026-12-23T12:20:00Z'));
    ctx.recorder.event('verdict.recorded-capacity', { steps: observed.steps });
    if (observed.steps[0]?.code !== 'no lane room' || observed.steps[0]?.way !== 'gate-room-request' || observed.steps[0]?.why !== why)
      return simWorldFailure('recorded capacity was not classified', JSON.stringify(observed.steps));
    const start = Date.parse('2026-12-23T12:00:00Z');
    const kinds = loadJobKinds(), store = fileDeskStore(join(ctx.universeRoot, 'recorded-dispatch'), () => start);
    const spots = ['spot-gcp-12231803-ad029f8b', 'spot-gcp-12231850-928b91e4', 'spot-gcp-12240239-136c5c70', 'spot-gcp-12240339-1f9decdb', 'spot-gcp-12240339-c86b76f4', 'spot-gcp-12252317-e54366a9'];
    for (const [i, host] of spots.entries()) for (let j = 0; j < 2; j++) {
      const n = i * 2 + j;
      const running = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(n + 1), head: String(n).padStart(40, 'a') } }, start).job;
      store.write({ ...running, status: 'running', host, startedAt: new Date(start).toISOString(), remoteRun: { id: `run-${n}`, delta: null } });
    }
    const pending = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '100', head: 'f'.repeat(40), avoid_hosts: 'avoided', head_move_not_measured: '1' } }, start).job;
    const dispatch = dispatchOnce(store, kinds, { nowMs: start, runnerHost: 'sim', alive: () => false, kill: () => {}, poll: () => null,
      room: () => [{ host: 'avoided', free: 2, slotCap: 2 }, ...spots.map(host => ({ host, free: 2, slotCap: 2 }))],
      registryHosts: () => new Set(['avoided', ...spots]), launch: () => { throw new Error('unexpected launch'); },
      runStates: jobs => new Map(jobs.map(j => [j.key, 'running' as const])) });
    const dispatchedWhy = dispatch.waiting?.find(w => w.key === pending.key)?.why;
    ctx.recorder.event('verdict.recorded-dispatch', { dispatch });
    if (!dispatchedWhy?.includes('room-0') || !dispatchedWhy.includes('avoided') || spots.some(host => !dispatchedWhy.includes(`${host} busy (2 slots)`)))
      return simWorldFailure('recorded host state was not dispatched', JSON.stringify(dispatch));
    const actualVerdict = lookAtVerdicts([pending], dispatch, [], null, policy, new Date('2026-12-23T12:20:00Z'));
    ctx.recorder.event('verdict.from-dispatch', { steps: actualVerdict.steps });
    if (actualVerdict.steps[0]?.code !== 'no lane room' || actualVerdict.steps[0]?.way !== 'gate-room-request' || actualVerdict.steps[0]?.why !== dispatchedWhy)
      return simWorldFailure('dispatch evidence did not reach the capacity verdict', JSON.stringify(actualVerdict.steps));
    const desk = await deskScenes[0]!.run(ctx);
    ctx.recorder.event('verdict.desk-tick', { result: desk });
    if (!desk.ok) return desk;
    const root = join(ctx.universeRoot, 'live-recorded'); mkdirSync(root, { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
    process.env.ELANOUS_STATE_DIR = root; process.env.RESOURCE_FACTS_LEDGER = join(root, 'resources.jsonl');
    try {
      const writes = spots.map(host => writeHost({ op: 'add', host, health: 'ready', by: 'GUARDIAN', reason: 'fixture' }, { ledgerPath: process.env.RESOURCE_FACTS_LEDGER, now: new Date(start) }));
      resetResourceFactsCache();
      const live = liveDeskStore(root);
      for (const [i, host] of spots.entries()) for (let j = 0; j < 2; j++) {
        const n = i * 2 + j;
        const r = submit(live, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: String(n + 1), head: String(n).padStart(40, 'a') } }, start).job;
        live.write({ ...r, status: 'running', host, startedAt: new Date(start).toISOString(), runner: { host: hostname(), pid: process.pid }, remoteRun: { id: `run-${n}`, delta: null, lastConfirmedAt: '2026-12-23T13:20:00.000Z' } });
      }
      const queued = submit(live, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '100', head: 'f'.repeat(40), avoid_hosts: spots[0], head_move_not_measured: '1' } }, start).job;
      const said: string[] = [];
      const tick = gateDeskScaleWith({ mailbox: () => ({}), pregateKpi: () => pregateKpiRow([], [], start), tellServers: body => { said.push(body); return true; }, boundary: { room: () => spots.map(host => ({ host, free: 2, slotCap: 2, tscSlots: 2 })), laneCap: () => null, launch: () => { throw new Error('unexpected launch'); } } });
      const run = async (min: number) => (await tick({ stateRoot: root, nowMs: start + min * 60_000 })).summary as any;
      const first = await run(20), second = await run(50), third = await run(80);
      const reason = first.dispatch?.waiting?.find((w: { key: string }) => w.key === queued.key)?.why;
      ctx.recorder.event('verdict.recorded-live', { dispatch: first.dispatch, verdict: [first.verdict, second.verdict, third.verdict], said, failures: failures(root) });
      if (!reason?.includes('room-0') || spots.some(host => !reason.includes(`${host} busy (2 slots)`))) return simWorldFailure('recorded state not reproduced in live tick', JSON.stringify({ dispatch: first.dispatch, registry: [...deskRegistryHosts(start + 1200000)], writes }));
      if (third.verdict.results[0]?.way !== 'repair' || said.length !== 1 || failures(root).length !== 0) return simWorldFailure('live tick failed capacity handling', JSON.stringify({ verdict: third.verdict, said, failures: failures(root) }));
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
      resetResourceFactsCache();
    }
  },
}];

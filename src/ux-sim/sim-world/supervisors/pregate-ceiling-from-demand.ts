import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { planScale, parseCapacityPolicy } from '../../../kit/gate-desk/capacity.js';
import { parseJobKinds, type Job } from '../../../kit/gate-desk/index.js';
import { hostRoom, parseStageSlotsPolicy, stageDemandOf, stageSlotsTick } from '../../../kit/stage-slots/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const yaml = (name: string) => readFileSync(new URL(`../../../../graphs/policies/${name}.yaml`, import.meta.url), 'utf8');
export function replayPregateCeiling() {
  const policy = parseStageSlotsPolicy(parse(yaml('stage-slots')));
  const kinds = parseJobKinds(yaml('job-kinds'));
  const capacity = parseCapacityPolicy(yaml('job-kinds'));
  const p = policy.stages.test!;
  const now = Date.parse('2026-12-22T00:00:00Z');
  const at = new Date(now).toISOString();
  // Contract fixture: 14 synthetic spots, half 32 GB and half 64 GB, with 120 queued jobs.
  const hosts = Array.from({ length: 14 }, (_, i) => ({ host: `fixture-${i}`, ok: true, why: 'ready', capacity: null,
    active: 0, ramGb: i % 2 ? 64 : 32, ncpu: 16 }));
  const room = hosts.reduce((sum, h) => sum + hostRoom(h, p.remoteLane!), 0);
  const run = (queued: number, cap: number, serviceMin?: number) => {
    const jobs: Job[] = Array.from({ length: queued }, (_, i) => ({ schema: 1, key: String(i), kind: 'pregate-light', by: 'sim',
      status: 'queued', attempt: 1, params: {}, submittedAt: at, queuedAt: at, updatedAt: at }));
    if (serviceMin) jobs.push({ ...jobs[0]!, key: 'completed', status: 'done',
      startedAt: new Date(now - serviceMin * 60_000).toISOString(), endedAt: at });
    const scale = planScale({ jobs, kinds, policy: capacity, room: { pregate: cap }, hostRoom: { pregate: room },
      capRoom: { pregate: cap }, scaleSlotsMax: 27, rows: [], state: { lanes: {} }, nowMs: now });
    const demand = stageDemandOf({ now, policy, deskScale: { at, lanes: scale.lanes }, stageTable: null });
    const result = stageSlotsTick({ now, policy, hosts: [], testHosts: hosts, ceilings: { test: 27 }, ghShareLeft: null,
      prev: { stages: { test: { cap } } }, demand, signalRows: [{ at, stage: 'test', cap, waiting: queued, done: 0, refused: {} }] });
    return { cap: result.testPlan!.cap, ceiling: (result.snapshot.stages.test as { demandCeiling?: number }).demandCeiling,
      required: demand.test?.ceilingSlots };
  };
  const burst = run(120, 27);
  return { room, burst, empty: run(0, burst.cap), fast: run(20, 6, 1), slow: run(20, 6, 10) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-CEILING-FROM-DEMAND-V2-PROOF',
  title: 'Pregate ceiling follows demand and host resources while preserving the per-host ops lever',
  async run(ctx) {
    const r = replayPregateCeiling();
    ctx.recorder.event('pregate.demand-ceiling', r);
    if (r.room !== 42 || r.burst.ceiling !== 42 || r.burst.cap !== 42 || r.empty.ceiling !== 6 || r.empty.cap !== 6
      || r.fast.ceiling !== 6 || r.slow.ceiling !== 20)
      return simWorldFailure(JSON.stringify(r), 'pregate ceiling from demand');
    return { ok: true };
  },
}];

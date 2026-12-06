import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import throughputPolicy from '../../../../graphs/policies/throughput-targets.yaml';
import { bodyRoom, loadFleetPoolPolicy, placeTask, type BodyFact, type HostLoad } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

const stages = ['child', 'pregate', 'review', 'train'] as const;
type Stage = typeof stages[number];
type Event = { stage: Stage; at: number; id?: number };
export function throughput(events: readonly Event[]): Record<Stage, number> {
  return Object.fromEntries(stages.map(stage => [stage, events.filter(e => e.stage === stage && e.at > 0 && e.at <= 360).length / 6])) as Record<Stage, number>;
}
const policy = loadFleetPoolPolicy();
// Synthetic host shapes (cores · GiB) mirroring the goal's fleet: one 32c/64G gate host, two 18c hosts (64G · 36G), four 8c/32G spots.
const hosts = [['host-32c', 32, 64], ['host-18c-a', 18, 64], ['host-18c-b', 18, 36], ...Array.from({length: 4}, (_, i) => [`spot-${i + 1}`, 8, 32])] as [string, number, number][];
const bodies: BodyFact[] = hosts.map(([host, cpus, gb]) => ({ id: host, host, cpus, kind: 'child-harness', universe: 'test', online: true, ramTotalMb: gb * 1024, ramFreeMb: gb * 1024 }));
const empty: HostLoad = { ramMb: 0, cpu: 0, byBody: {} };

/** A logical minute clock; arrivals [0,360), completions (0,360]. Completions release first,
 * then arrivals, then queues are measured before FIFO dispatch, downstream stages first.
 * Equal-time completions retain dispatch order; unfinished work is not counted. */
export function bindingConstraint(blockedQueue: Readonly<Record<string, number>>): string {
  return Object.entries(blockedQueue).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? 'none';
}

export function simulate(seed: number, fixed: boolean, options: { pregatePerHost?: boolean } = {}) {
  const duration = (id: number, stage: Stage): number => {
    let x = (Math.imul(id + 1, 2654435761) ^ Math.imul(seed, 1597334677) ^ (stage === 'child' ? 12345 : 54321)) >>> 0;
    x ^= x >>> 16; x = Math.imul(x, 2246822519) >>> 0; x ^= x >>> 13;
    // Deliberately optimistic synthetic two-point distribution: 99% shortest, 1% longest.
    return stage === 'child' ? (x % 100 === 0 ? 90 : 30) : stage === 'pregate' ? (x % 100 === 0 ? 40 : 10) : 1;
  };
  const queues: Record<Stage, number[]> = { child: [], pregate: [], review: [], train: [] };
  const maxQueue: Record<Stage, number> = { child: 0, pregate: 0, review: 0, train: 0 };
  const running: { id: number; stage: Stage; host: string; end: number }[] = [];
  const events: Event[] = [];
  let reusedBatchAdmissions = 0;
  // Each host holds at most one conductor batch, until all of that batch's children finish.
  const batches = new Map<string, { remaining: number; admitted: number }>();
  const blockedByStage: Record<string, Partial<Record<Stage, number>>> = {};
  const blockedQueue: Record<string, number> = {};
  const recordBlock = (name: string, stage: Stage): void => {
    blocked[name] = (blocked[name] ?? 0) + 1;
    const byStage = blockedByStage[name] ??= {};
    byStage[stage] = (byStage[stage] ?? 0) + 1;
    blockedQueue[name] = Math.max(blockedQueue[name] ?? 0, queues[stage].length);
  };
  const blocked: Record<string, number> = { 'batch_goals_max=6': 0, 'max_parallel=8': 0, 'batches per_host=1': 0, 'pregate per_host=1': 0, 'host bodyRoom': 0 };
  for (let now = 0; now <= 360; now++) {
    for (const job of running.filter(j => j.end === now)) {
      running.splice(running.indexOf(job), 1); events.push({stage: job.stage, at: now, id: job.id});
      if (fixed && job.stage === 'child') { const batch = batches.get(job.host)!; if (--batch.remaining === 0) batches.delete(job.host); }
      const next = stages[stages.indexOf(job.stage) + 1]; if (next) queues[next].push(job.id);
    }
    if (now < 360) queues.child.push(now);
    for (const stage of stages) maxQueue[stage] = Math.max(maxQueue[stage], queues[stage].length);
    if (now === 360) break;
    for (const stage of [...stages].reverse()) while (queues[stage].length) {
      // An active batch can admit up to six goals in total and run up to eight at once.
      // A host can hold only one batch; full batches keep their host until completion.
      const available = fixed && stage === 'child'
        ? bodies.filter(b => { const batch = batches.get(b.host); return !batch || (batch.admitted < 6 && batch.remaining < 8); })
        : bodies;
      if (fixed && stage === 'child' && !available.length) {
        const hasBatchSlots = [...batches.values()].some(b => b.admitted < 6);
        recordBlock(hasBatchSlots ? 'max_parallel=8' : 'batch_goals_max=6', stage);
        recordBlock('batches per_host=1', stage);
        break;
      }
      const loads = new Map<string, HostLoad>();
      for (const job of running) { const old = loads.get(job.host) ?? empty; const cost = policy.bodies['child-harness']; loads.set(job.host, { ramMb: old.ramMb + cost.rssMb, cpu: old.cpu + cost.cpu, byBody: {} }); }
      const pregateLimited = fixed && options.pregatePerHost !== false && stage === 'pregate';
      const allowed = pregateLimited ? available.filter(b => !running.some(j => j.stage === 'pregate' && j.host === b.host)) : available;
      if (!allowed.length && pregateLimited) { recordBlock('pregate per_host=1', stage); break; }
      const result = placeTask({ env: { taskId: String(queues[stage][0]), description: stage, prompt: '', payer: null, universe: 'test', bodies: ['child-harness'] }, bodies: allowed, loads, avoid: new Set(), payerLive: 0, gate: null, policy });
      if (result.kind === 'wait') { recordBlock('host bodyRoom', stage); break; }
      const id = queues[stage].shift()!;
      running.push({ id, stage, host: result.body.host, end: now + duration(id, stage) });
      if (fixed && stage === 'child') {
        const host = result.body.host;
        if (batches.has(host)) reusedBatchAdmissions++;
        const batch = batches.get(host) ?? { remaining: 0, admitted: 0 };
        batch.remaining++; batch.admitted++; batches.set(host, batch);
      }
    }
  }
  // Rank observed, actually blocked stages by their peak backlog; lexical order breaks ties.
  return { rates: throughput(events), maxQueue, blocked, blockedByStage, blockedQueue, reusedBatchAdmissions, binding: bindingConstraint(blockedQueue), initialRoom: bodies.reduce((n, b) => n + bodyRoom(b, empty, policy), 0), completed: events.length, events };
}
const config = parse(readFileSync(new URL('../../worlds/packs/fleet/pool-50-per-hour.yaml', import.meta.url), 'utf8')) as { cases: { fixed: { verdict: string; binding: string }; room: { verdict: string; minimum_per_hour: number } } };
function effectiveTarget(policyTarget: number, scenarioMinimum: number): number {
  if (!Number.isFinite(policyTarget) || policyTarget <= 0) throw new Error('invalid lands_per_hour policy target');
  return Math.max(policyTarget, scenarioMinimum);
}
export function roomVerdict(rate: number, policyTarget: number, scenarioMinimum: number): 'GREEN' | 'RED' {
  return rate >= effectiveTarget(policyTarget, scenarioMinimum) ? 'GREEN' : 'RED';
}
export function pool50Scenario(policyTarget: number): SimWorldScenario {
  return { id: 'POOL-50-PER-HOUR', title: 'fixed caps versus host-derived room', async run(ctx) {
  const fixed = simulate(ctx.seed, true); const room = simulate(ctx.seed, false);
  const withoutPregateCap = simulate(ctx.seed, true, { pregatePerHost: false });
  const target = effectiveTarget(policyTarget, config.cases.room.minimum_per_hour);
  ctx.recorder.event('pool-50-per-hour', { seed: ctx.seed, target, fixed: { ...fixed, verdict: fixed.rates.train < target ? 'RED (expected)' : 'GREEN' }, room: { ...room, verdict: roomVerdict(room.rates.train, policyTarget, config.cases.room.minimum_per_hour) }, withoutPregateCap });
  if (config.cases.fixed.verdict !== 'RED' || fixed.rates.train >= target || fixed.binding !== config.cases.fixed.binding || withoutPregateCap.rates.train <= fixed.rates.train || config.cases.room.verdict !== 'GREEN' || room.rates.train < target) return { ok: false, reason: 'throughput', diff: `fixed ${fixed.rates.train}/h (${fixed.binding}); counterfactual ${withoutPregateCap.rates.train}/h; room ${room.rates.train}/h` };
  return { ok: true };
} };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [pool50Scenario(throughputPolicy.targets.lands_per_hour)];

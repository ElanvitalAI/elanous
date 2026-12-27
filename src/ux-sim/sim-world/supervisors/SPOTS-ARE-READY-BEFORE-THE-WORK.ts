import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { emptyFleet, loadSpotPolicy, observeWarmReserve, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { nodePlace, readLedger, loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const demand = (n: number) => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 2 + 10 * n } } } });
const launches = (w: ReturnType<typeof spotWorld>) => w.calls.filter(c => c.startsWith('launch:')).length;

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SPOTS-ARE-READY-BEFORE-THE-WORK',
  title: 'A wave is bought in one round and recent placements warm the next seat',
  async run(ctx) {
    const errors: string[] = [];
    const tailDir = join(ctx.universeRoot, 'tail');
    mkdirSync(tailDir, { recursive: true });
    const old = JSON.stringify({ kind: 'placed', ts: '2026-12-25T22:00:00Z', goals: ['old'] }) + '\n';
    writeFileSync(join(tailDir, 'events.jsonl'), old.repeat(4000) + JSON.stringify({ kind: 'placed', ts: '2026-12-26T00:55:00Z', host: 'spot', goals: ['new'] }) + '\n{"torn":');
    const tailFleet = emptyFleet();
    tailFleet.workers.push({ host: 'spot', market: 'spot', launchedAt: '2026-12-26T00:45:00Z' } as SpotWorker);
    const tail = observeWarmReserve(tailDir, tailFleet, loadSpotPolicy(), new Date('2026-12-26T01:00:00Z'), 10);
    ctx.recorder.event('bounded-tail', { bytesRead: tail?.bytesRead, skippedRows: tail?.skippedRows, placements: tail?.placedLastHour, firstGoalMin: tail?.firstGoalMin });
    if (!tail || tail.bytesRead !== 65536 || tail.skippedRows !== 1 || tail.placedLastHour !== 1 || tail.firstGoalMin !== 10) errors.push(`C1: tail observation ${JSON.stringify(tail)}`);
    const wave = spotWorld(join(ctx.universeRoot, 'wave'), { firstTries: 10, gateMinutes: 9, stageSlots: () => demand(8) });
    try {
      wave.tick(60); wave.setPressure(true);
      await wave.walk('guardian-spot-workers');
      const count = launches(wave);
      ctx.recorder.event('wave', { missing: 8, launched: count });
      if (count !== 8) errors.push(`C1: expected eight launches in one round, got ${count}`);
    } finally { wave.restoreEnv(); }

    const limited = spotWorld(join(ctx.universeRoot, 'budget'), { now: new Date('2026-12-26T14:00:00Z'), firstTries: 10, gateMinutes: 9, stageSlots: () => demand(8) });
    try {
      limited.setPressure(true);
      const d = limited.deps();
      d.policy.budget.stageDailyCapUsd = 0.7;
      await limited.walk('guardian-spot-workers', d);
      const count = launches(limited), events = limited.events();
      const reason = events.some(e => /daily budget cap/i.test(JSON.stringify(e)));
      ctx.recorder.event('budget', { launched: count, reason });
      if (count !== 3 || !reason) errors.push(`E2: expected three launches and daily budget reason, got ${count}, reason=${reason}`);
    } finally { limited.restoreEnv(); }

    const conductorDir = join(ctx.universeRoot, 'steady', 'conductor');
    mkdirSync(conductorDir, { recursive: true });
    let placed: Record<string, number> = {};
    const steady = spotWorld(join(ctx.universeRoot, 'steady'), { now: new Date('2026-12-26T00:00:00Z'), firstTries: 10, conductorDir, placedBatches: () => placed, relayRoom: async () => ({ slots: 20 }), lease: async () => ({ ok: true, detail: '' }), stageSlots: () => ({ stages: {} }) });
    try {
      const proofDir = join(steady.root, 'spot-workers', 'hand-proof');
      mkdirSync(proofDir, { recursive: true });
      writeFileSync(join(proofDir, 'golden-aws.json'), JSON.stringify({ imageFamily: 'golden-aws', host: 'proof', batch: 'proof', at: '2026-12-25T23:00:00Z', envelopes: [{ id: 'proof', state: 'done', pr: 1 }] }));
      steady.tick(60); steady.setPressure(false);
      await steady.walk('guardian-spot-workers');
      const quiet = launches(steady);
      // The conductor's actual placement event format, from a synthetic upstream placement.
      appendFileSync(join(conductorDir, 'events.jsonl'), JSON.stringify({ ts: '2026-12-26T00:59:00.000Z', kind: 'placed', host: 'local', batch: 'b1', goals: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', 'g8'] }) + '\n');
      steady.tick(1); steady.setPressure(false);
      await steady.walk('guardian-spot-workers');
      const warm = steady.fleet().workers.filter(w => w.state === 'ready');
      ctx.recorder.event('steady', { quietLaunches: quiet, placementsLastHour: 8, readyWarm: warm.length });
      if (quiet !== 0) errors.push(`E1: quiet hour started ${quiet} workers`);
      if (!warm.length) errors.push('C2: recent placements did not produce a ready warm worker');
      if (warm.length) {
        const id = 'WARM-NEXT-GOAL', at = steady.now.toISOString();
        const goal: GoalRow = { id, version: '0.4.5', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: 'works', route: 'goal', why: 'small', status: 'verified', attempts: 0, at, triedHosts: [], goal: `${id}\n\n${contractDocumentBlock(simCellContract(id))}\n`, contract: simCellContract(id), brain: 'template' };
        writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
        const jobs: Array<{ host: string; ids: string[] }> = [];
        const ports = { hosts: (purpose: string) => purpose === 'ta-launch' ? Object.entries(steady.registry).filter(([, row]) => (row.roles as string[]).includes('hand')).map(([host]) => host) : [],
          preemptible: () => true, accountPin: () => ({ account: null, why: 'synthetic' }),
          launch: (host: string, _batch: string, goals: Array<{ id: string }>) => { jobs.push({ host, ids: goals.map(g => g.id) }); return { ok: true, detail: 'synthetic' }; },
          capacityAskRead: () => null, capacityAskWrite: () => true } as unknown as ConductorPorts;
        const deps: ConductorDeps = { dir: conductorDir, runId: 'warm-next', now: steady.now, policy: loadFleetConductorPolicy(), ports };
        const before = launches(steady);
        const result = nodePlace(deps);
        const batches = Object.values(readLedger(deps).batches);
        ctx.recorder.event('next-goal', { result, jobs, batches, launchesBefore: before });
        if (!jobs.some(j => warm.some(w => w.host === j.host)) || !batches.some(b => b.goals.includes(id))) errors.push(`C2: conductor did not place the next goal on the warm spot: ${JSON.stringify({ result, jobs, batches })}`);
        else placed = { [jobs[0]!.host]: 1 };
        if (launches(steady) !== before) errors.push('C2: taking the next goal started another machine');
        steady.tick(3); steady.setPressure(false); await steady.walk('guardian-spot-workers');
        placed = {};
      }
      // Keep sampling through a quiet hour; the existing idle rule should end any warmed worker.
      for (let i = 0; i < 21; i++) { steady.tick(3); steady.setPressure(false); await steady.walk('guardian-spot-workers'); }
      const remaining = steady.fleet().workers.filter(w => ['ready', 'joining', 'onboarding', 'launching'].includes(w.state)).length;
      const observation = steady.events().filter(e => e.kind === 'warm-reserve-observed').at(-1);
      if (warm.length && remaining) errors.push(`E1: ${remaining} idle workers remained after a quiet hour`);
      if (observation?.workers !== 0 || observation?.placedLastHour !== 0) errors.push(`E1: expected zero reserve after one quiet hour: ${JSON.stringify(observation)}`);
      if (!steady.calls.some(c => c.startsWith('terminate:'))) errors.push('E1: no idle spot was terminated');
      ctx.recorder.event('quiet', { remaining, observation });
    } finally { steady.restoreEnv(); }
    return errors.length ? { ok: false, diff: errors.join(' | ') } : { ok: true };
  },
}];

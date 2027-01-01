// A failed capsule is retried through the conductor's queue, placement and harvest doors.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { queueGoalWrite } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { baseShaFetchScene } from '../fleet/capsule-base-sha-fetch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'FU-RECOVERY-2E8025E470B4F0B47F4A-2220';
const FILES = ['src/worker/capsule-snapshot-live.ts', 'src/worker/fleet-child-harness-worktree.ts', 'src/worker/fleet-child-harness.ts'];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-2E8025E470B4F0B47F4A-2220-PROOF',
  title: 'Recovery is placed again and harvested with its PR open',
  async run(ctx) {
    mkdirSync(join(ctx.universeRoot, 'base'), { recursive: true });
    const base = await baseShaFetchScene(join(ctx.universeRoot, 'base'));
    ctx.recorder.event('capsule-base', base);
    if (!base.launched || !base.correctHead || base.successFetches !== 1 || !base.contractHead || base.contractFetches !== 1 || !base.snapshotReady || base.snapshotSuccessFetches !== 1 || base.snapshotFetches !== 1 || !base.snapshotNamedRefusal || base.missingFetches !== 1 || !base.namedRefusal || base.refusal !== '' || base.snapshotError !== '') return simWorldFailure('capsule base regression', JSON.stringify(base));
    const root = join(ctx.universeRoot, 'state'), dir = join(root, 'fleet', 'conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-22T05:00:00.000Z';
    const row = { id: ID, version: '0.4.33', kind: 'implement', world: 'supervisors', priority: 'P0', title: ID, done: 'Retry and harvest', route: 'goal', why: 'sim', status: 'verified', attempts: 0, at, triedHosts: [], goal: 'Repair the recovery', files: FILES } satisfies GoalRow;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [ID]: { ...row, status: 'failed', host: 'hand-a', summary: 'capsule failed' } }, batches: {}, pregates: {} }));
    const { files: _files, ...replacement } = row;
    queueGoalWrite(dir, { op: 'launch', id: ID, at, row: replacement, retry: true, retryMax: 3, keepHosts: false });
    let reply: string | null = null; const launches: string[] = []; const viewed: number[] = [];
    const ports = { boards: () => ['0.4.33'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
      hosts: (purpose: string) => purpose === 'ta-launch' ? ['hand-a'] : [],
      accountPin: () => ({ account: null, why: 'sim', env: {} }),
      launch: (_host: string, _batch: unknown, goals: GoalRow[]) => { launches.push(...goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
      readBatch: () => reply, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
      prView: (pr: number) => { viewed.push(pr); return { state: 'OPEN', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }; }, prReady: () => true, mail: () => false,
    } as unknown as ConductorPorts;
    const policy = loadFleetConductorPolicy();
    const d: ConductorDeps = { dir, now: new Date(at), runId: 'sim-recovery', policy: { ...policy, placement: { ...policy.placement, batchGoalsUnmeasured: 1 } }, ports };
    const saved = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = root;
    try {
      nodeHarvest(d);
      const retried = readLedger(d).goals[ID];
      nodePlace(d);
      const placed = readLedger(d).goals[ID];
      reply = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: ID, state: 'done', summary: `CHILD_RESULT ${ID} pr=50237 head=${'a'.repeat(40)}` }] })}`;
      nodeHarvest({ ...d, now: new Date(Date.parse(at) + 60_000) });
      const harvested = readLedger(d).goals[ID];
      const observed = { retryStatus: retried?.status, attempts: retried?.attempts, files: retried?.files, launches, placed: placed?.status, harvested: harvested?.status, pr: harvested?.pr, viewed };
      ctx.recorder.event('recovery-conductor', observed);
      if (observed.retryStatus !== 'verified' || observed.attempts !== 1 || JSON.stringify(observed.files) !== JSON.stringify(['src/worker/capsule-snapshot-live.ts', 'src/worker/fleet-child-harness-worktree.ts', 'src/worker/fleet-child-harness.ts']) || JSON.stringify(launches) !== JSON.stringify(['FU-RECOVERY-2E8025E470B4F0B47F4A-2220']) || observed.placed !== 'placed' || observed.harvested !== 'done' || observed.pr !== 50237 || !viewed.includes(50237)) return simWorldFailure(JSON.stringify(observed), 'conductor retry and open PR harvest not measured');
      return { ok: true };
    } finally { if (saved === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = saved; }
  },
}];

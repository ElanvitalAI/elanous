// Three open PRs report the same failing test at their present heads.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodePlace, nodeWrite, nodeVerify, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { admittedWorkers } from './admitted-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-FAILURE-IN-MANY-PRS-IS-REPAIRED-ONCE-REST-U1', title: 'One shared red starts one repair',
  async run(ctx) {
    const root = ctx.universeRoot, dir = join(root, 'loop-agents', 'fleet-conductor'), seat = join(root, 'seat');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T09:00:00.000Z'), policy = loadFleetConductorPolicy();
    const heads = Object.fromEntries([101, 102, 103].map((pr, i) => [pr, { head: String(i + 1).repeat(40), at: +now }]));
    writeFileSync(join(dir, 'open-heads.json'), JSON.stringify(heads));
    for (const pr of [101, 102, 103]) {
      const head = heads[pr]!.head, path = join(seat, 'RES', 'evidence', 'PREGATE-RED', `${pr}-${head.slice(0, 12)}-gate`);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'receipt.json'), JSON.stringify({ pr, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] }));
      writeFileSync(join(path, 'focused.raw'), '(fail) shared failure [1.00ms]\n');
    }
    const kind = policy.board.kinds.find(k => k.repairsPr)?.kind ?? 'land-repair';
    const goals = [101, 102, 103].map(pr => ({ id: `LAND-REPAIR-${pr}`, version: '0.4.12', kind, world: 'fleet', priority: 'P0', title: `repair ${pr}`, done: 'repair', route: 'goal', why: 'red', status: 'verified', attempts: 0, at: now.toISOString(), goal: `Repair PR #${pr}`, triedHosts: [] } as GoalRow));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
    const concurrent = join(root, 'concurrent'), concurrentDir = join(concurrent, 'loop-agents', 'fleet-conductor');
    mkdirSync(concurrentDir, { recursive: true });
    cpSync(join(dir, 'ledger.json'), join(concurrentDir, 'ledger.json'));
    cpSync(join(dir, 'open-heads.json'), join(concurrentDir, 'open-heads.json'));
    cpSync(seat, join(concurrent, 'seat'), { recursive: true });
    const started: string[] = [], batch = loadFleetBatchPolicy(), ram = (batch.capsuleRssMb + batch.testPeakMb) * 4 + batch.osReserveMb;
    const ports = { ...liveGoalFactPorts(root, seat), boards: () => ['0.4.12'], throughput: () => ({ lands: null, target: null }), boardList: () => [], boardSet: () => true,
      brain: async () => null, hosts: admittedWorkers(['local-1']), accountPin: () => ({ account: null, why: 'sim' }),
      batchHost: () => ({ hostname: 'local-1', cpus: policy.placement.hostCoresPerBatch * 4, load1: 0, totalRamMb: ram, freeRamMb: ram }),
      launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { started.push(...rows.map(r => r.id)); return { ok: true, detail: 'launched' }; },
      readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
      prView: (pr: number) => ({ state: 'OPEN', isDraft: true, head: heads[pr]?.head, branch: `fleet/land-repair-${pr}`, title: `fleet: repair ${pr}`, labels: [] }), prReady: () => false, mail: () => false,
    } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, now, runId: 'sim', policy, ports };
    const receipts = ports.redHeads!([101, 102, 103]);
    const input = [101, 102, 103].map(pr => receipts.get(pr)?.reds[0]?.names[0]);
    const result = nodePlace(deps);
    const grouped = Object.values(readLedger(deps).goals).filter(g => g.kind === 'shared-red');
    if (JSON.stringify(input) !== JSON.stringify(['shared failure', 'shared failure', 'shared failure'])) return simWorldFailure('receipts missing', JSON.stringify(input));
    if (grouped.length !== 1 || grouped[0]?.title !== 'Repair shared failure: shared failure') return simWorldFailure('shared rule did not create one named repair', JSON.stringify(grouped));
    if (started.length !== 0 || goals.some(g => JSON.stringify(readLedger(deps).goals[g.id]?.sharedRepairDeps) !== JSON.stringify([grouped[0]!.id]))) return simWorldFailure('PR repairs did not wait', JSON.stringify(started));
    await nodeWrite(deps);
    nodeVerify(deps);
    nodePlace({ ...deps, runId: 'sim-again', now: new Date(+now + 60_000) });
    const statuses = Object.values(readLedger(deps).goals).map(g => g.status);
    ctx.recorder.event('shared-red', { input, started, statuses, outcome: result.outcome });
    if (JSON.stringify(started) !== JSON.stringify([grouped[0]!.id])) return simWorldFailure('expected exactly one shared repair launch', JSON.stringify({ started, statuses }));
    nodePlace({ ...deps, runId: 'sim-third', now: new Date(+now + 120_000) });
    if (JSON.stringify(started) !== JSON.stringify([grouped[0]!.id])) return simWorldFailure('repeat round started another repair', JSON.stringify(started));
    // The existing inbox-cause deduplication remains independent of receipt-name deduplication.
    const oldDir = join(root, 'old', 'loop-agents', 'fleet-conductor'); mkdirSync(oldDir, { recursive: true });
    const oldGoals = ['OLD-A', 'OLD-B'].map(id => ({ ...goals[0]!, id, kind: 'implement', title: id, goal: `Implement ${id}` }));
    writeFileSync(join(oldDir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(oldGoals.map(g => [g.id, g])), batches: {}, pregates: {} }));
    const oldStarted: string[] = [];
    const oldPorts = { ...ports, redHeads: () => new Map(), failureFacts: () => new Map(oldGoals.map(g => [g.id, { status: 'open', line: 'the same concrete failure', goalId: g.id }])),
      launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { oldStarted.push(...rows.map(r => r.id)); return { ok: true, detail: 'launched' }; } } as ConductorPorts;
    nodePlace({ ...deps, dir: oldDir, ports: oldPorts, runId: 'old' });
    if (oldStarted.length !== 1) return simWorldFailure('existing cause deduplication changed', JSON.stringify(oldStarted));
    const oldStatuses = Object.values(readLedger({ ...deps, dir: oldDir }).goals).map(g => g.status).sort();
    if (JSON.stringify(oldStatuses) !== JSON.stringify(['placed', 'verified'])) return simWorldFailure('existing cause wait lost a goal', JSON.stringify(oldStatuses));
    // Pin the earlier inbox-cause carrier lifecycle, not just two new goals in one queue.
    const cutoff = +now - policy.placement.sameFailureWaitHours * 3_600_000;
    const oldCases = [
      { name: 'placed', carrier: { status: 'placed' }, expected: [] },
      { name: 'ship', carrier: { status: 'ship' }, expected: [] },
      { name: 'open-recent', carrier: { status: 'carded', pr: 701, progressAt: new Date(cutoff + 1).toISOString() }, expected: [] },
      { name: 'open-expired', carrier: { status: 'carded', pr: 701, progressAt: new Date(cutoff).toISOString() }, expected: ['OLD-B'] },
      { name: 'closed', carrier: { status: 'carded', pr: 701, progressAt: now.toISOString() }, pregate: 'closed', expected: ['OLD-B'] },
      { name: 'merged', carrier: { status: 'carded', pr: 701, progressAt: now.toISOString() }, pregate: 'merged', expected: ['OLD-B'] },
      { name: 'merged-on-main', carrier: { status: 'carded', pr: 701, progressAt: now.toISOString() }, merged: true, expected: ['OLD-B'] },
      { name: 'different-cause', carrier: { status: 'placed' }, different: true, expected: ['OLD-B'] },
    ];
    for (const c of oldCases) {
      const caseDir = join(root, 'old-lifecycle', c.name, 'loop-agents', 'fleet-conductor'); mkdirSync(caseDir, { recursive: true });
      const carrier = { ...oldGoals[0]!, ...c.carrier }, waiting = oldGoals[1]!;
      writeFileSync(join(caseDir, 'ledger.json'), JSON.stringify({ goals: { [carrier.id]: carrier, [waiting.id]: waiting }, batches: {}, pregates: c.pregate ? { '701': { state: c.pregate } } : {} }));
      const launched: string[] = [];
      const casePorts = { ...oldPorts, mergedOnMain: () => !!c.merged,
        failureFacts: () => new Map([[carrier.id, { status: 'open', line: c.different ? 'another concrete failure' : 'the same concrete failure', goalId: carrier.id }], [waiting.id, { status: 'open', line: 'the same concrete failure', goalId: waiting.id }]]),
        launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { launched.push(...rows.map(r => r.id)); return { ok: true, detail: 'launched' }; } } as ConductorPorts;
      nodePlace({ ...deps, dir: caseDir, ports: casePorts, runId: `old-${c.name}` });
      if (JSON.stringify(launched) !== JSON.stringify(c.expected)) return simWorldFailure('existing cause carrier lifecycle changed', JSON.stringify({ case: c.name, expected: c.expected, launched }));
    }
    // Once each PR has moved, its old red is not evidence to coalesce the current heads.
    writeFileSync(join(dir, 'open-heads.json'), JSON.stringify(Object.fromEntries([101, 102, 103].map(pr => [pr, { head: 'f'.repeat(40), at: +now }]))));
    const staleDir = join(root, 'stale', 'loop-agents', 'fleet-conductor'); mkdirSync(staleDir, { recursive: true });
    writeFileSync(join(staleDir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(goals.map(g => [g.id, g])), batches: {}, pregates: {} }));
    const staleStarted: string[] = [];
    const stalePorts = { ...ports, launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { staleStarted.push(...rows.map(r => r.id)); return { ok: true, detail: 'launched' }; } } as ConductorPorts;
    nodePlace({ ...deps, dir: staleDir, ports: stalePorts, runId: 'stale' });
    if (staleStarted.length !== 3) return simWorldFailure('old heads were treated as current failures', JSON.stringify(staleStarted));
    const unreadDir = join(root, 'unread', 'loop-agents', 'fleet-conductor'); mkdirSync(unreadDir, { recursive: true });
    const unrelated = { ...goals[0]!, id: 'OTHER-WORK', kind: 'implement', title: 'Other work', goal: 'Implement other work' };
    writeFileSync(join(unreadDir, 'ledger.json'), JSON.stringify({ goals: { [goals[0]!.id]: goals[0], [unrelated.id]: unrelated }, batches: {}, pregates: {} }));
    const unreadStarted: string[] = [];
    const unreadPorts = { ...ports, redHeads: () => { throw new Error('receipt store unavailable'); }, launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { unreadStarted.push(...rows.map(r => r.id)); return { ok: true, detail: 'launched' }; } } as ConductorPorts;
    nodePlace({ ...deps, dir: unreadDir, ports: unreadPorts, runId: 'unread' });
    if (JSON.stringify(unreadStarted) !== JSON.stringify(['OTHER-WORK'])) return simWorldFailure('unread receipts must hold repairs but not other work', JSON.stringify(unreadStarted));
    const worker = join(import.meta.dir, 'one-failure-concurrent-worker.ts');
    const spawn = (id: string, mode: string) => Bun.spawn([process.execPath, worker, concurrent, id, mode], { stdout: 'ignore', stderr: 'ignore' });
    const first = spawn('cut', 'cut');
    try {
      for (let i = 0; i < 600 && !existsSync(join(concurrent, 'launch-entered')); i++) await Bun.sleep(50);
      if (!existsSync(join(concurrent, 'launch-entered'))) return simWorldFailure('first process did not reach launch', String(await first.exited));
      const second = spawn('second', 'normal');
      if (await second.exited !== 0) return simWorldFailure('second process failed', 'worker failed');
      const otherLock = JSON.parse(readFileSync(join(concurrent, 'lock-second.json'), 'utf8'));
      if (otherLock.ok !== false || otherLock.holder !== 'cut') return simWorldFailure('simultaneous conductor was not held', JSON.stringify(otherLock));
      writeFileSync(join(concurrent, 'cut-now'), 'yes');
      await first.exited;
      writeFileSync(join(concurrent, 'cut-ended'), 'yes');
      const next = spawn('next', 'normal');
      if (await next.exited !== 0) return simWorldFailure('recovery process failed', 'worker failed');
      const launches = readFileSync(join(concurrent, 'launches'), 'utf8').trim().split('\n');
      const after = readLedger({ ...deps, dir: concurrentDir });
      if (launches.length !== 1) return simWorldFailure('cut caused a duplicate repair', JSON.stringify(launches));
      if (Object.keys(after.goals).length !== 4 || Object.values(after.goals).filter(g => g.status === 'placed').length !== 1) return simWorldFailure('cut lost or duplicated a goal record', JSON.stringify(after.goals));
    } finally { first.kill(); }
    return { ok: true };
  },
}];
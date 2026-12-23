import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, submitFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { goalQueueState, queueGoalWrite, takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import type { SimWorldScenario } from '../types.js';

// Process lifecycle: three short children race for one lock at the end; each ends by itself (60 s cap) and is awaited.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAILURE-GOAL-QUEUE',
  title: 'A repair goal written while the conductor holds its lock waits for the conductor instead of failing',
  async run({ universeRoot: root }) {
    const t0 = Date.parse('2026-12-22T08:00:00Z'), minute = 60_000;
    const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const lock = join(dir, 'conductor.lock');
    const hold = (at: number): void => { mkdirSync(dir, { recursive: true }); writeFileSync(lock, JSON.stringify({ run: 'conductor', at: new Date(at).toISOString() })); };
    const cells: string[] = [];
    const helpers = { brain: async () => 'P0 medium STRUCTURAL', register: (_: string, c: { id: string }) => { cells.push(c.id); } };
    const row = (id: string) => failures(root).find(r => r.id === id)!;
    const goals = () => readLedger({ dir }).goals;
    // the conductor harvests under its own lock: the queue goes into the ledger there
    const harvest = (at: number): void => { hold(at); nodeHarvest({ dir, now: new Date(at), policy: loadFleetConductorPolicy(), runId: 'conductor',
      ports: { hosts: () => [], mainSubjects: () => [] } as unknown as ConductorPorts }); rmSync(lock); };

    // the lock is taken: no error, the owner is decided, the goal waits, and the count says so
    const a = await submitFailure('The export writes an empty file', { kind: 'test', ref: 'src/export.test.ts' }, root, t0);
    hold(t0);
    const swept = await sweepFailures(root, t0 + 1000, helpers);
    assert.equal(row(a.id).error, undefined, 'a taken lock is not this incident\'s error');
    assert.deepEqual([row(a.id).owner, row(a.id).status, typeof row(a.id).queued], ['RECOVERY', 'routed', 'number']);
    assert.deepEqual(Object.keys(goals()), []);
    assert.equal(swept.goalQueue?.waiting, 1);
    // a second sweep while it waits writes nothing twice
    hold(t0 + 6 * minute);
    const again = await sweepFailures(root, t0 + 6 * minute, helpers);
    assert.deepEqual([again.goalQueue, cells.length], [{ waiting: 1, oldestMin: 6 }, 1]);
    assert.match(again.line, /1 goals wait for the conductor, oldest 6 min/u);

    // the conductor's next run writes it; the file goes, the incident follows its goal
    harvest(t0 + 7 * minute);
    const id = row(a.id).goalId!;
    assert.deepEqual([goals()[id]?.status, goals()[id]?.why, goalQueueState(dir, t0).waiting], ['verified', 'failure-inbox ' + a.id, 0]);
    await sweepFailures(root, t0 + 8 * minute, helpers);
    assert.deepEqual([row(a.id).queued, row(a.id).error, cells.length], [undefined, undefined, 1]);

    // closing a green incident under the lock closes it now; its unplaced goal is retired at the conductor's turn
    hold(t0 + 9 * minute);
    await closeFailure(a.id, 'test green receipt-1', root, t0 + 9 * minute);
    assert.equal(row(a.id).status, 'closed');
    harvest(t0 + 10 * minute);
    assert.equal(goals()[id]?.status, 'done');

    // a goal somebody else's live repair keeps out is asked for again, not forgotten
    const p = await submitFailure('Review gate failed', { kind: 'pr', ref: '#17', head: 'a'.repeat(40) }, root, t0 + 11 * minute);
    hold(t0 + 11 * minute);
    await sweepFailures(root, t0 + 11 * minute, helpers);
    const goalId = row(p.id).goalId!, book = join(dir, 'ledger.json');
    const olderHead = (status: string): void => { const l = JSON.parse(readFileSync(book, 'utf8'));
      l.goals[goalId] = { ...l.goals[id], id: goalId, status, repairHead: 'b'.repeat(40), at: new Date(t0 + 11 * minute).toISOString() };
      writeFileSync(book, JSON.stringify(l)); };
    olderHead('verified');
    harvest(t0 + 12 * minute);
    assert.deepEqual([goals()[goalId]?.repairHead, goalQueueState(dir, t0).waiting], ['b'.repeat(40), 0], 'a live repair of an older head keeps the PR');
    await sweepFailures(root, t0 + 13 * minute, helpers);
    assert.match(row(p.id).error ?? '', /Active repair/u);
    olderHead('failed');
    await sweepFailures(root, t0 + 14 * minute, helpers);
    assert.deepEqual([goals()[goalId]?.status, goals()[goalId]?.repairHead, row(p.id).error], ['verified', 'a'.repeat(40), undefined]);

    // refused by a repair under another name: the refusal changes neither the goal nor the incident, and the next sweep still sees it
    const q = await submitFailure('Review gate failed', { kind: 'pr', ref: '#18', head: 'c'.repeat(40) }, root, t0 + 15 * minute);
    hold(t0 + 15 * minute);
    await sweepFailures(root, t0 + 15 * minute, helpers);
    await sweepFailures(root, t0 + 15 * minute + 1000, helpers);
    const mine = row(q.id).goalId!, other = 'ELAN-REVIEW-PR-18-FIX';
    const otherRepair = (status: string): void => { const l = JSON.parse(readFileSync(book, 'utf8'));
      l.goals[other] = { ...l.goals[goalId], id: other, status, repairHead: 'd'.repeat(40), at: new Date(t0 + 15 * minute).toISOString() };
      writeFileSync(book, JSON.stringify(l)); };
    otherRepair('verified');
    harvest(t0 + 16 * minute);
    assert.deepEqual([goals()[mine], goalQueueState(dir, t0).waiting], [undefined, 0], 'the other repair keeps the PR');
    await sweepFailures(root, t0 + 16 * minute + 1000, helpers);
    assert.match(row(q.id).error ?? '', /Active repair/u, 'the sweep after the refusal asks again');
    otherRepair('failed');
    await sweepFailures(root, t0 + 17 * minute, helpers);
    assert.deepEqual([goals()[mine]?.status, row(q.id).error, row(q.id).queued], ['verified', undefined, undefined]);

    // oldest first, a bounded number per turn · an unreadable file is set aside · a write that comes meanwhile stays for the next turn
    const box = join(dir, 'goal-queue'), waiting = () => readdirSync(box).map(f => f.replace(/~.*json$/u, '')).sort();
    const write = (n: number, at: number) => ({ op: 'launch', at: new Date(at).toISOString(), id: 'G-' + n, retry: false, keepHosts: false, row: { ...goals()[id]!, id: 'G-' + n, status: 'verified' } as Row }) as const;
    for (const n of [3, 1, 2]) queueGoalWrite(dir, write(n, t0 + n * minute));
    writeFileSync(join(box, 'broken.json'), '{');
    const turn = takeGoalQueue(dir, {}, 2);
    assert.deepEqual([turn.taken, turn.bad.length], [['G-1', 'G-2'], 1]);
    // until the ledger is saved every file is still there: a run that dies here loses nothing
    assert.deepEqual(waiting(), ['G-1', 'G-2', 'G-3', 'broken.json.bad']);
    queueGoalWrite(dir, { ...write(2, t0 + 4 * minute), retry: true });
    turn.settle();
    assert.deepEqual(waiting(), ['G-2', 'G-3', 'broken.json.bad']);
    // two writes of one goal are one goal: the newest counts, in the place of the first
    queueGoalWrite(dir, { op: 'retire', at: new Date(t0 + 5 * minute).toISOString(), id: 'G-3', why: goals()[id]!.why!, summary: 'green meanwhile' });
    assert.deepEqual(goalQueueState(dir, t0 + 5 * minute), { waiting: 2, oldestMin: 2 });

    // the lock is free at the next sweep: it puts the waiting goals in itself
    rmSync(join(box, 'broken.json.bad'));
    await sweepFailures(root, t0 + 18 * minute, helpers);
    assert.deepEqual([goals()['G-2']?.status, goals()['G-3'], goalQueueState(dir, t0).waiting], ['verified', undefined, 0]);
    // nothing but an unreadable file: it is set aside too
    writeFileSync(join(box, 'broken.json'), '{');
    await sweepFailures(root, t0 + 19 * minute, helpers);
    assert.deepEqual(waiting(), ['broken.json.bad']);

    // the conductor and the inbox take the same lock at the same time from two processes: no write is lost
    const race = join(root, 'race'); mkdirSync(race);
    const child = join(import.meta.dir, 'FAILURE-GOAL-QUEUE.lock-child.ts');
    const runs = ['conductor', 'inbox', 'inbox'].map(role => Bun.spawn([process.execPath, child, role, race], { stdout: 'pipe', stderr: 'pipe', timeout: 60_000 }));
    const wrote = await Promise.all(runs.map(async r => { const text = await new Response(r.stdout).text(); assert.equal(await r.exited, 0, await new Response(r.stderr).text()); return Number(text); }));
    assert.ok(wrote.every(n => n > 0), 'each got the lock at least once: ' + wrote);
    assert.equal(JSON.parse(readFileSync(join(race, 'ledger.json'), 'utf8')).writes, wrote.reduce((a, b) => a + b, 0), 'a write was lost between two holders');
    return { ok: true };
  },
}];

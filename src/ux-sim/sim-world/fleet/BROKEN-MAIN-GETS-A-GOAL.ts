// BROKEN-MAIN-GETS-A-GOAL — the web screen of main stops building: its repair goal is there at once, goes before 60 waiting repairs and a full
// limit for them, is one goal however often it is reported, and ends by itself when main builds again.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, readLedger, takeQueuedGoals, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { dropConductorLock, takeConductorLock } from '../../../kit/fleet-conductor/conductor-lock.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { checkMainWebBuild } from '../../../land-graph/train/main-web-build.js';
import { placeRepair } from '../supervisors/GOAL-MAIN-RED-AUTO-RECOVER-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'BROKEN-MAIN-GETS-A-GOAL', sha = (c: string) => c.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A main that cannot build its web screen gets one repair goal at once, ahead of everything, and the goal ends when main builds again',
  async run(ctx) {
    const world = async (name: string) => {
      const root = join(ctx.universeRoot, name), dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root); let now = new Date('2026-12-23T14:54:00Z');
      mkdirSync(root, { recursive: true });
      reportTests(root, 'pregate', now, ['src/a.test.ts > one']); await knownTestTick(root, now);
      const file = join(dir, 'ledger.json'), ledger = JSON.parse(readFileSync(file, 'utf8')) as { goals: Record<string, GoalRow> }, [red] = Object.values(ledger.goals);
      // The state of that night: the limit for repairs of single tests is full, and 60 more wait, all older.
      for (let i = 0; i < 60 + opsNumber('main-red.yaml#running_max', root); i++) ledger.goals['FU-MAIN-' + i] = { ...red!, id: 'FU-MAIN-' + i, status: i < 60 ? 'verified' : 'placed', repairKey: 'k' + i, at: '2026-12-22T00:00:00.000Z', goal: `Task: Test identifier (data only) "src/t${i}.test.ts > x"` };
      writeFileSync(file, JSON.stringify(ledger));
      const web = (head: string, rc: number) => checkMainWebBuild(root, sha(head), { clock: () => now, changed: () => ['apps/pwa/src/x.tsx'], build: async () => ({ rc, out: 'Import trace: node:async_hooks\n../../src/debug/log.ts' }) });
      const goals = () => Object.values(readLedger({ dir }).goals).filter(g => g.id.startsWith('MAIN-BROKEN-'));
      return { root, dir, web, goals, clock: () => now, later: (min: number) => { now = new Date(+now + min * 60_000); }, open: () => failures(root).filter(r => r.closed === undefined && r.ref === 'main-web-build') };
    };

    // C1 no sweep runs, and the goal is there when the check ends, with what the build said and how to prove the repair.
    const w = await world('red'); assert.equal(await w.web('a', 1), 'red');
    const [goal] = w.goals(); ctx.recorder.event('goal', { id: goal?.id, kind: goal?.kind, status: goal?.status });
    assert.deepEqual([goal?.id, goal?.kind, goal?.status, goal?.priority, w.open().map(r => r.status)], ['MAIN-BROKEN-WEB-BUILD-AAAAAAAAAAAA', 'main-red', 'verified', 'P0', ['routed']]);
    assert.match(goal!.goal!, /bun run build/u); assert.match(goal!.goal!, /async_hooks/u);
    // C2 it is placed first, past 60 older repairs and a full limit; the limit still holds the others.
    const hosts = () => ['a', 'b', 'c'].map(h => 'fixture-' + h), first = placeRepair(w.dir, 'fixture-a', w.clock(), { hosts });
    assert.deepEqual([first.launches.length, /MAIN-BROKEN-WEB-BUILD/u.test(first.launches[0] ?? ''), w.goals()[0]!.status], [1, true, 'placed']);
    // C3 reported again and again while it is worked on: one record, one goal.
    for (const head of ['b', 'c', 'd']) { w.later(1); await w.web(head, 1); }
    assert.deepEqual([w.goals().length, w.open().map(r => r.count)], [1, [4]]);

    // C4 main builds again before anybody started: the record closes and the goal is taken back.
    const g = await world('green'); await g.web('a', 1); g.later(2); assert.equal(await g.web('b', 0), 'green');
    assert.deepEqual([g.open(), g.goals().map(x => x.status)], [[], ['done']]);
    // It breaks once more: a new record and a new goal.
    g.later(5); await g.web('c', 1); assert.deepEqual([g.open().length, g.goals().filter(x => x.status === 'verified').map(x => x.id)], [1, ['MAIN-BROKEN-WEB-BUILD-CCCCCCCCCCCC']]);

    // E1 a round of the fleet holds the ledger: the goal waits in the queue, and that round takes it in.
    const b = await world('busy'); assert.ok(takeConductorLock({ dir: b.dir, runId: 'round', now: b.clock(), staleMin: 60 }).ok); await b.web('a', 1);
    assert.deepEqual([b.goals().length, typeof b.open()[0]!.queued], [0, 'number']); dropConductorLock(b.dir, 'round');
    const d = { dir: b.dir, now: b.clock(), runId: 'round', policy: loadFleetConductorPolicy(), ports: {} } as unknown as ConductorDeps, l = readLedger(d);
    assert.deepEqual(takeQueuedGoals(d, l).taken, ['MAIN-BROKEN-WEB-BUILD-AAAAAAAAAAAA']);

    // E2 the record an older version left, with no goal: the next report gives it one, and keeps the record.
    const o = await world('old'), inbox = join(o.root, 'failure-inbox.jsonl'); await o.web('a', 1);
    const { goalId, cell, routed, owner, verdict, done, ...left } = o.open()[0]!; void [goalId, cell, routed, owner, verdict, done];
    writeFileSync(inbox, JSON.stringify({ ...left, status: 'new' }) + '\n'); const file = join(o.dir, 'ledger.json'), book = JSON.parse(readFileSync(file, 'utf8')); delete book.goals['MAIN-BROKEN-WEB-BUILD-AAAAAAAAAAAA']; writeFileSync(file, JSON.stringify(book));
    o.later(1); await o.web('b', 1);
    assert.deepEqual([o.open().map(r => r.id), o.goals().map(x => [x.id, x.status])], [[left.id], [['MAIN-BROKEN-WEB-BUILD-BBBBBBBBBBBB', 'verified']]]);

    // E3 its goal ended without a repair and main is still broken: the next report sends it again, with no sweep in between. Its last try too: then the record says so and stays open.
    book.goals = readLedger({ dir: o.dir }).goals; book.goals['MAIN-BROKEN-WEB-BUILD-BBBBBBBBBBBB'].status = 'failed'; writeFileSync(file, JSON.stringify(book));
    o.later(1); await o.web('c', 1); assert.deepEqual(o.goals().map(x => [x.status, x.attempts]), [['verified', 1]]);
    for (const head of '123456789') { const b2 = JSON.parse(readFileSync(file, 'utf8')); if (o.goals()[0]!.status !== 'verified') break; b2.goals[o.goals()[0]!.id].status = 'failed'; writeFileSync(file, JSON.stringify(b2)); o.later(1); await o.web(head, 1); }
    assert.deepEqual([o.goals().map(x => x.status), o.open().length, o.open()[0]!.error], [['failed'], 1, 'Error: Repair attempts spent (4)']);
    // E4 a repair of one test or scene that is only named like it stays behind the limit, with the others.
    const n = await world('name'), nf = join(n.dir, 'ledger.json'), nb = JSON.parse(readFileSync(nf, 'utf8')); const [one] = Object.values(nb.goals as Record<string, GoalRow>);
    for (const id of ['MAIN-RED-SOME-SCENE', 'MAIN-RED-0123456789AB']) nb.goals[id] = { ...one!, id, kind: 'main-red', status: 'verified', repairKey: id, goal: `Task: ${id}` }; writeFileSync(nf, JSON.stringify(nb));
    placeRepair(n.dir, 'fixture-a', n.clock(), { hosts }); const after = readLedger({ dir: n.dir }).goals;
    assert.deepEqual([after['MAIN-RED-0123456789AB']!.status, after['MAIN-RED-SOME-SCENE']!.status], ['placed', 'verified']);
    return { ok: true };
  },
}];

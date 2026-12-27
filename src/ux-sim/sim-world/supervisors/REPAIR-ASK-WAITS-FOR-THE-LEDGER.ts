import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { applyGoalWrite, queuedGoalWrites, waitingGoals } from '../../../kit/fleet-conductor/goal-queue.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairCellContract, repairClaimOf, loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario } from '../types.js';

// 12-24: from 04:10 on the desk asked for 16 pull request repairs every two minutes, and every ask came back «busy» while a round held the ledger.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-ASK-WAITS-FOR-THE-LEDGER',
  title: 'A pull request repair asked for while a round holds the ledger waits in the line, and the rules are read again when it is taken',
  async run({ universeRoot: root }) {
    const dir = join(root, 'loop-agents', 'fleet-conductor'), lock = join(dir, 'conductor.lock'), book = join(dir, 'ledger.json'), t0 = Date.parse('2026-12-24T00:00:00Z');
    mkdirSync(dir, { recursive: true });
    let at = t0;
    const hold = (): void => writeFileSync(lock, JSON.stringify({ run: 'round', at: new Date(at).toISOString() }));
    const policy = loadFleetConductorPolicy(), rp = loadRepairCellPolicy(), kind = policy.board.kinds.find(k => k.repairsPr)!;
    const claim = (pr: number, cls: string): string | null => repairClaimOf(rp, pr, cls);
    const repair = { prefix: kind.prefix, kind: kind.kind, progressMin: 60, contract: (id: string, pr: number, cls: string) => repairCellContract(id, pr, cls, claim(pr, cls)), done: (pr: number, cls: string) => claim(pr, cls) ?? 'repaired' };
    const door = (who: string) => conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'sim', now: () => new Date(at), runId: who, repair });
    const ask = (who: string, pr: number, head: string) => door(who).spawn({ target: 'child-harness', owner: who, params: { elan: who },
      goal: `PR #${pr} @ ${head.repeat(12)} — refused review-must-fix: review fail\nrepo: /repo\ngate: pregate\ndone when: probe:pr-ready` } as never);
    const goals = () => readLedger({ dir }).goals as Parameters<typeof applyGoalWrite>[0];
    const unexpected = () => { throw new Error('unexpected conductor port'); };
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected,
      brain: unexpected, batchHost: unexpected, accountPin: unexpected, prView: unexpected,
      launch: unexpected, mail: unexpected, hosts: () => [], mainSubjects: () => [],
    };
    const round = (): void => { hold(); nodeHarvest({ dir, now: new Date(at), policy, runId: 'round', ports }); rmSync(lock); };
    const put = (id: string, more: object): void => { const l = JSON.parse(readFileSync(book, 'utf8')); l.goals[id] = { ...l.goals[id], id, ...more }; writeFileSync(book, JSON.stringify(l)); };
    const id = 'LAND-REPAIR-101';

    // the ledger is held: the ask is taken, its asker sees it working, and a second ask for the same head adds nothing
    hold();
    const one = await ask('desk-1', 101, 'a'), two = await ask('desk-2', 101, 'a');
    assert.deepEqual([one, two].map(r => r.ok ? r.workerId : r.refused), [`conductor:${id}`, `conductor:${id}#desk-2`]);
    assert.deepEqual([queuedGoalWrites(dir).length, (await door('desk-1').collect(`conductor:${id}`) as { state?: string }).state], [1, 'working']);

    // the round takes it: one goal, once, with its contract
    round();
    assert.deepEqual([goals()[id]?.status, goals()[id]?.repairHead, !!goals()[id]?.contract, goals()[id]?.attempts, waitingGoals(dir).size], ['routed', 'a'.repeat(12), true, 0, 0]);

    // the same ask while it runs joins it, held or not · another head waits for the one that runs
    put(id, { status: 'placed' });
    at += 60_000;
    hold();
    const joined = await ask('desk-3', 101, 'a'), other = await ask('desk-3', 101, 'b');
    assert.equal(joined.ok && joined.workerId, `conductor:${id}#desk-3`);
    assert.match(other.ok ? '' : other.refused, /LAND-REPAIR-101 does not cover head b/u);
    round();
    assert.deepEqual([goals()[id]?.joiners, goals()[id]?.previousRepairs?.length], [['desk-3'], 0]);

    // it failed: the next ask is a second attempt, it keeps the first one's record, and its number is right before and after the round
    put(id, { status: 'failed', why: 'red' });
    at += 60_000;
    hold();
    const again = await ask('desk-4', 101, 'b');
    assert.equal(again.ok && again.workerId, `conductor:${id}@1`);
    assert.equal((await door('desk-4').collect(`conductor:${id}@1`) as { state?: string }).state, 'working');
    // a round that dies after it saved the ledger reads the same write once more: still one attempt
    const write = queuedGoalWrites(dir)[0]!;
    round();
    const twice = { ...goals() } as Parameters<typeof applyGoalWrite>[0];
    applyGoalWrite(twice, write);
    assert.deepEqual([twice[id]?.previousRepairs?.map(p => p.why), goals()[id]?.repairHead, twice[id]?.joiners], [['red'], 'b'.repeat(12), undefined]);

    // while an ask waits, somebody else's repair of that pull request starts: the round leaves that one alone
    at += 60_000;
    hold();
    assert.equal((await ask('desk-5', 102, 'c')).ok, true);
    put('LAND-REPAIR-102', { ...goals()[id], id: 'LAND-REPAIR-102', status: 'placed', repairHead: 'd'.repeat(12), at: new Date(at).toISOString() });
    round();
    assert.deepEqual([goals()['LAND-REPAIR-102']?.repairHead, goals()['LAND-REPAIR-102']?.status, waitingGoals(dir).size], ['d'.repeat(12), 'placed', 0]);

    // an ask stopped while it waits leaves the line
    hold();
    assert.equal((await ask('desk-6', 103, 'e')).ok, true);
    await door('desk-6').stop('conductor:LAND-REPAIR-103', 'not needed');
    round();
    assert.equal(goals()['LAND-REPAIR-103'], undefined);
    return { ok: true };
  },
}];

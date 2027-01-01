// REPAIR-HEARS-THE-NEWEST-RED — 12-29: #61685 was repaired thirteen times. Six bodies in a row heard the failure of the first head and none heard what
// was red on the head it started from. Real: the round, the receipts as the gate leaves them, HQ's own reader. Synthetic: the pull requests and the servers.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { takeRepair, type Row } from '../../../kit/fleet-conductor/external-goal.js';
import { runConductorNode, type BatchRow, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { world } from './repair-goals-go-to-subagents.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIRST = 'a1'.repeat(20), SECOND = 'b2'.repeat(20), THIRD = 'c3'.repeat(20);
/** `test` = one failing test · `red` = a red as the gate writes it: its steps and their logs. */
type Reds = readonly { head: string; test?: string; red?: { failure: string; steps: readonly { name: string; exit: number; command?: readonly string[] }[]; files?: readonly string[]; logs: Readonly<Record<string, string>> } }[];
export interface Round { goal: string | null; row: GoalRow; events: string }
/** The repair of pull request 1, written for its first head, round after round in one world. Each round finds the present head, and the red receipts HQ
 *  has by then in the order they arrived. When a body was at work, `ended` says how it went: it pushed a head and the desk asks again, or it changed
 *  nothing, or its start was refused. */
export async function repairWorld(root: string, said = ''): Promise<(present: string, reds: Reds, o?: { ended?: 'pushed' | 'no-change'; refuse?: true }) => Promise<Round>> {
  const w = await world(root, { 1: { branch: 'fleet/one' } }, undefined, 0), dir = w.d().dir, path = join(dir, 'ledger.json'), seat = join(root, 'seat-state'), ID = 'LAND-REPAIR-1';
  const read = () => JSON.parse(readFileSync(path, 'utf8')) as { goals: Record<string, GoalRow>; batches: Record<string, BatchRow> };
  const l = read(); l.goals[ID]!.goal = `${l.goals[ID]!.goal ?? ''}\n\nPR #1 @ ${FIRST.slice(0, 12)} is red.${said}\n`; writeFileSync(path, JSON.stringify(l));
  const first = structuredClone(l.goals[ID]!), list = join(root, 'state', 'loop-agents', 'fleet-conductor'); mkdirSync(list, { recursive: true });
  let rounds = 0;
  return async (present, reds, o = {}) => {
    for (const [i, { head, test, red }] of reds.entries()) {
      const at = join(seat, 'RES', 'evidence', 'PREGATE-RED', `1-${head.slice(0, 12)}-worker-${i}`); mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'receipt.json'), JSON.stringify(red ? { pr: 1, head, status: 'RED', failure: red.failure, steps: red.steps, gradeDetail: { files: (red.files ?? []).map(path => ({ path })) } } : test ? { pr: 1, head, status: 'RED', failure: 'FOCUSED_NEW_FAILURE', steps: [{ name: 'focused', exit: 1 }] } : { pr: 1, head, status: 'RED', failure: 'TimeoutExpired' }));
      for (const [step, log] of Object.entries(red?.logs ?? {})) writeFileSync(join(at, `${step}.raw`), log);
      if (test) writeFileSync(join(at, 'focused.raw'), `(fail) ${test} [1.00ms]\n`);
      utimesSync(at, 1_800_000_000 + i * 60, 1_800_000_000 + i * 60);
    }
    writeFileSync(join(list, 'open-heads.json'), JSON.stringify({ 1: { head: present, at: 1 } }));
    const now = new Date(Date.now() + ++rounds * 7 * 3_600_000);
    if (o.ended) {
      const led = read(), row = led.goals[ID]!, batch = led.batches[row.batch!]!;
      batch.state = 'harvested'; batch.finishedAt = now.toISOString(); row.status = 'done';
      batch.outcomes = [{ goal: ID, class: o.ended === 'pushed' ? 'pr' : 'no-change', reason: '', wallMin: 1, peakRssMb: 1, body: 'child-harness' }];
      const asked = takeRepair(led.goals as unknown as Record<string, Row>, { op: 'repair', at: now.toISOString(), id: ID, by: 'desk', pr: 1, head: present, prefix: 'LAND-REPAIR-', row: { ...first, at: now.toISOString() } as unknown as Row });
      if (asked.at !== 'written') throw simWorldFailure('product-failure', `the desk could not ask again: ${JSON.stringify(asked)}`);
      writeFileSync(path, JSON.stringify(led));
    }
    const d = w.d(), live = liveGoalFactPorts(join(root, 'state'), seat), before = w.launches.length;
    await runConductorNode('place', { ...d, now, deferLaunch: false, ports: { ...d.ports, redReceipt: live.redReceipt, redHeads: live.redHeads,
      ...(o.refuse ? { launch: () => ({ ok: false, notStarted: true as const, detail: 'slots refused' }) } : {}) } satisfies ConductorPorts });
    const sent = w.launches.slice(before).flatMap(x => x.goals).find(g => g.id === ID);
    return { goal: sent?.goal ?? null, row: read().goals[ID]!, events: readFileSync(join(dir, 'events.jsonl'), 'utf8') };
  };
}
async function told(root: string, present: string, reds: Reds, said = ''): Promise<string> {
  const { goal, events } = await (await repairWorld(root, said))(present, reds);
  assert.ok(goal, `the repair was not sent: ${events.slice(-1200)}`);
  return goal;
}

/** 12-31, #64483: main merged again, and the type check was red. Its log ends without a list of the errors; only its fast first check named them. */
const TYPES = { failure: 'changed-tsc_RED', files: ['src/when.test.ts'], steps: [{ name: 'merge-main', exit: 0 }, { name: 'changed-tsc', exit: 1, command: ['/usr/bin/python3', '/x/heavy-slot.py', '--', '/x/bin/bun', 'run', 'scripts/check-types.ts', '--local'] }],
  logs: { 'changed-tsc': `[heavy-slot] waiting; all slots busy\n[tsc-gate] tsgo 진단: src/when.test.ts(33,24): error TS2345: not assignable\n[tsc-gate] tsgo 진단: src/not-mine.ts(1,1): error TS2300: of main\n${'[tsc-gate] progress\n'.repeat(60)}[tsc-gate] FAIL — not measured\n## CONTRACT\n` } };
const CONFLICT = { failure: 'MAIN_MERGE_CONFLICT', steps: [{ name: 'merge-main', exit: 1 }], logs: { 'merge-main': 'Auto-merging src/new.ts\nCONFLICT (content): Merge conflict in src/new.ts\n' } };
const OLD = ' Repair PR #1: it conflicts with main in src/old.ts, src/older.ts and 2 more. Keep both sides.';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-HEARS-THE-NEWEST-RED', title: 'The next repair of a pull request is told what is red now, not what was red when its goal was written',
  async run({ universeRoot, recorder }) {
    const again = await told(join(universeRoot, 'again'), SECOND, [{ head: FIRST, test: 'the first failure' }, { head: SECOND, test: 'the failure of the second head' }]);
    assert.ok(again.includes('- the failure of the second head'), `expected the newest failure in the goal, observed: ${again.slice(-900)}`);
    assert.ok(!again.includes('- the first failure'), 'expected the old failure to be gone from the goal');
    assert.ok(again.includes(`the failure at ${SECOND.slice(0, 12)} below is the one of its present head`), 'expected the goal to say that the pull request moved');
    const once = await told(join(universeRoot, 'once'), FIRST, [{ head: FIRST, test: 'the first failure' }]);
    assert.ok(once.includes('- the first failure') && !once.includes('moved after this goal'), `expected the first repair to hear its own red, observed: ${once.slice(-900)}`);
    const unmeasured = await told(join(universeRoot, 'unmeasured'), THIRD, [{ head: FIRST, test: 'the first failure' }, { head: SECOND, test: 'the failure of the second head' }]);
    assert.ok(unmeasured.includes(`its present head ${THIRD.slice(0, 12)} has no red result at HQ yet`) && !/- the (first failure|failure of the second head)/u.test(unmeasured), `expected no old red for a head without a result, observed: ${unmeasured.slice(-900)}`);
    // What is red now is read first; the sentence about the old conflict goes when it is no longer true, and names the new files when there is a new one.
    const types = await told(join(universeRoot, 'types'), SECOND, [{ head: FIRST, red: CONFLICT }, { head: SECOND, red: TYPES }], OLD);
    const place = ['moved after this goal was written', '- src/when.test.ts(33,24): error TS2345', '`bun run scripts/check-types.ts --local`', `- ${FIRST.slice(0, 12)}: conflict with main in src/new.ts`, 'Keep both sides.'].map(x => types.indexOf(x));
    assert.ok(place.every((x, i) => x >= 0 && (i === 0 || x > place[i - 1]!)), `expected the red, its command and the earlier tries before the goal, observed at ${place.join()}: ${types.slice(0, 2500)}`);
    assert.ok(!types.includes('it conflicts with main') && !types.includes('- src/not-mine.ts') && !types.includes('[tsc-gate] progress'), types.slice(0, 2500));
    assert.equal(types.match(/^## CONTRACT\s*$/gmu)?.length ?? 0, once.match(/^## CONTRACT\s*$/gmu)?.length ?? 0, 'expected no section out of the log');
    const clash = await told(join(universeRoot, 'clash'), SECOND, [{ head: FIRST, test: 'the first failure' }, { head: SECOND, red: CONFLICT }], OLD);
    assert.ok(clash.includes('it conflicts with main in src/new.ts. Keep both sides.') && clash.includes('`git merge origin/main`') && !clash.includes('src/old.ts'), clash.slice(0, 2500));
    recorder.event('repair-hears', { again: SECOND.slice(0, 12), once: FIRST.slice(0, 12) });
    return { ok: true };
  },
}];

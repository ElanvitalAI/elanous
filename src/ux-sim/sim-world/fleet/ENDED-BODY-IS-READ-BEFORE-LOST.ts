// ENDED-BODY-IS-READ-BEFORE-LOST. S: HQ gives a server back, or its cloud takes it, while a body still works there. C: on 12-31 a body worked on for 88 minutes,
// ended by itself, and HQ wrote «host lost» without asking the server, which still answered. Q: when is a body lost? A: only when its server no longer answers,
// or the notice cut it short. What it said at its end is harvested first, and while it works nobody starts a second one.
// Done-when: On a server that is being taken back, a body that ended by itself is harvested with its own result, done or failed, whichever of the two passes looks first.
// Done-when: E1 it still works: it stays and gets no second body, also when HQ itself gives the server back · E2 the server no longer answers: lost, as before.
// Done-when: E3 the notice cut it short, or it never started: it goes on elsewhere from its copy, without a try counted · E4 of two goals of one batch one ended and one was cut: each goes its own way.
// The conductor's nodes, ledger and drain file are real; the servers, their answers and the clock are played.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeCheckpoint, nodeHarvest, readLedger, writeCheckpointState, type BatchRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadSpotCheckpointPolicy, NOT_STARTED, spotCheckpointPolicyPath, STOPPED } from '../../../worker/spot-checkpoint.js';
import { acceptSpotSignal, spotDrain } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';
import { rig } from './spot-edge-conductor.js';

const REPO = join(import.meta.dir, '../../../..'), ONE = 'WORK-CELL', TWO = 'OTHER-CELL', A = 'spot-one', LOST = 'host lost before envelope collection';
type Answer = ReturnType<ConductorPorts['readBatch']>;
const out = (...envelopes: object[]): string => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes });

function world(dir: string, o: { readonly answer: Answer; readonly own?: boolean; readonly copy?: string; readonly two?: boolean }) {
  const now = new Date(), min = (n: number): string => new Date(+now + n * 60_000).toISOString();
  const r = rig(join(dir, 'fleet'), ONE, h => h === A, {
    drain: h => spotDrain(dir, h), goingAway: h => spotDrain(dir, h)?.signal === 'interrupt', machineEnded: () => false, quietBatch: () => true,
    fetchCheckpoints: () => ({ ok: false, detail: 'not asked here' }), readBatch: () => o.answer,
  } as Partial<ConductorPorts>, loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)));
  r.hosts = [];   // no place for a next body: only what becomes of this one is looked at
  const d = { ...r.d(now), runId: 'sim' }, l = readLedger(d), goals = o.two ? [ONE, TWO] : [ONE];
  l.goals[TWO] = { ...l.goals[ONE]!, id: TWO, title: TWO };
  for (const id of goals) Object.assign(l.goals[id]!, { status: 'placed', host: A, batch: 'b1' });
  l.batches.b1 = { id: 'b1', host: A, at: min(-100), goals, state: 'placed', executionPath: 'subagent' } as unknown as BatchRow;
  writeFileSync(join(r.dir, 'ledger.json'), JSON.stringify(l));
  // Every goal has a copy of the last minute, as on 12-31: a copy alone is no reason to move.
  writeCheckpointState(d, { hosts: { [A]: { pulledAt: min(-1), ok: true } }, goals: Object.fromEntries(goals.map(id => [id, { host: A, goal: id, ref: `refs/x/${id}`, branch: `park/${id}`,
    head: '1'.repeat(40), base: 'a'.repeat(40), at: min(-1), reason: id === goals.at(-1) && o.copy || 'interval' }])) } as unknown as Parameters<typeof writeCheckpointState>[1]);
  acceptSpotSignal(dir, A, 'interrupt', min(-88), +now - 88 * 60_000, () => {}, () => {}, o.own === true);
  const says = (kind: string): number => !existsSync(join(r.dir, 'events.jsonl')) ? 0 : readFileSync(join(r.dir, 'events.jsonl'), 'utf8').split('\n').filter(x => x.includes(`"kind":"${kind}"`)).length;
  const see = () => { const x = readLedger(d), b = x.batches.b1!; return { batch: b.state, lost: (b.outcomes ?? []).some(y => y.reason === LOST), goals: goals.map(id => ({ status: x.goals[id]!.status, why: x.goals[id]!.why, tries: x.goals[id]!.attempts, said: x.goals[id]!.summary ?? '' })) }; };
  return { d, see, says, starts: r.launches, checkpoint: () => nodeCheckpoint(d), harvest: () => nodeHarvest(d) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-BODY-IS-READ-BEFORE-LOST', title: 'What a body said at its end is read before HQ calls it lost, on a server that is being taken back',
  run: async ctx => {
    const at = (name: string): string => join(ctx.universeRoot, name);
    const failed = { id: ONE, state: 'failed', summary: 'the test is still red: 1 fail' }, done = { id: ONE, state: 'done', summary: `CHILD_RESULT ${ONE} pr=none test-green ${'2'.repeat(40)} 5 pass 0 fail` };
    for (const own of [false, true]) for (const [name, said] of [['failed', failed], ['done', done]] as const) {
      const w = world(at(`${name}-${own}`), { answer: out(said), own });
      w.checkpoint();   // the pass that wrote «host lost» on 12-31 looks first
      const first = w.see();
      assert.deepEqual([first.batch, first.lost, first.goals[0]!.status, w.says('ended-body-waits-for-harvest')], ['placed', false, 'placed', 1], `${name} ${own}: ${JSON.stringify(first)}`);
      w.harvest();
      const then = w.see();
      assert.deepEqual([then.batch, then.lost], ['harvested', false], JSON.stringify(then));
      assert.ok(then.goals[0]!.status !== 'placed' && then.goals[0]!.said.includes(said.summary.slice(0, 20)), JSON.stringify(then));
      w.checkpoint(); assert.equal(w.see().lost, false); assert.equal(w.starts.length, 0);
    }

    // E1
    for (const own of [false, true]) {
      const w = world(at(`works-${own}`), { answer: null, own });
      w.checkpoint(); w.harvest(); w.checkpoint();
      assert.deepEqual([w.see().batch, w.see().goals[0]!.status, w.says('old-body-unconfirmed') > 0, w.starts.length], ['placed', 'placed', true, 0], `own ${own}: ${JSON.stringify(w.see())}`);
    }

    // E2
    const silent = world(at('silent'), { answer: { unreachable: 'timed out' } });
    silent.harvest(); assert.equal(silent.see().batch, 'placed');
    silent.checkpoint(); assert.deepEqual([silent.see().batch, silent.see().lost, silent.see().goals[0]!.tries], ['lost', true, 0]);

    // E3
    for (const [name, o] of Object.entries({ cut: { answer: out({ id: ONE, state: 'failed', summary: 'aborted' }), copy: `${STOPPED} action=terminate` }, never: { answer: out({ id: ONE, state: 'refused', summary: NOT_STARTED }) } })) {
      const w = world(at(name), o);
      w.harvest(); assert.equal(w.see().goals[0]!.status, 'placed', name);
      w.checkpoint(); assert.deepEqual([w.see().goals[0]!.why, w.see().goals[0]!.tries], ['infra_interrupted', 0], `${name}: ${JSON.stringify(w.see())}`);
    }

    // E4
    const pair = world(at('pair'), { two: true, answer: out(failed, { id: TWO, state: 'failed', summary: 'aborted' }), copy: `${STOPPED} action=terminate` });
    pair.checkpoint();
    assert.deepEqual([pair.see().batch, pair.see().goals.map(g => g.status), pair.see().goals[1]!.why], ['placed', ['placed', 'verified'], 'infra_interrupted'], JSON.stringify(pair.see()));
    pair.harvest();
    assert.deepEqual([pair.see().batch, pair.see().lost, pair.see().goals[0]!.said.includes('still red'), pair.see().goals[1]!.tries], ['harvested', false, true, 0], JSON.stringify(pair.see()));
    ctx.recorder.event('ended.read', { ok: true });
    return { ok: true };
  },
}];

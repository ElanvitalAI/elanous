// CASE-WITHOUT-OWNER-GETS-ONE-TRIAL. S: a case holds its goals until it is repaired. Q: and when nobody repairs it? (12-31 02:20: 75 goals behind four
// cases, the oldest for 14 hours.) A: one goal of the case goes ahead after same_failure_wait_hours; its result lets the others go or holds them again.
// A goal with a kept copy of its work goes too, and starts from that copy (KEPT-COPY-GOES-ON: 14 of them stood behind cases that were closed).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, takeShipTicketsFromLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000, T0 = Date.parse('2026-12-30T00:00:00.000Z'), MINE = ['HELD-1', 'HELD-2', 'HELD-3'], COPY = 'a'.repeat(40);
const checkpoint = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));

function world(root: string, seed: number) {
  const dir = join(root, 'loop-agents', 'fleet-conductor'), merged = new Set<number>(), policy = loadFleetConductorPolicy(), at = (ms: number) => new Date(ms).toISOString();
  mkdirSync(dir, { recursive: true });
  const goal = (id: string): GoalRow => ({ id, title: id, done: 'done', version: '0.4.35', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal', why: '', status: 'verified', at: at(T0), attempts: 0, triedHosts: [],
    files: [`docs/${id}.md`], cls: 'environment', batch: 'failed-batch', goal: `${id} — implement\n\nTask: x\n\n${contractDocumentBlock(simCellContract(id))}\n` } as unknown as GoalRow);
  const save = (l: unknown): void => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  const ids = [...MINE, 'KEPT', 'FREE']; if (seed % 2) ids.reverse();
  save({ goals: Object.fromEntries(ids.map(id => [id, goal(id)])), batches: { 'failed-batch': { id: 'failed-batch', host: 'old-host', state: 'harvested', goals: [...MINE, 'KEPT'], at: at(T0 - HOUR) } }, pregates: {} });
  writeFileSync(join(dir, 'checkpoints.json'), JSON.stringify({ hosts: {}, goals: { KEPT: { goal: 'KEPT', host: 'old-host', head: COPY, base: null, reason: 'interval', ref: 'refs/kept/KEPT', at: at(T0) } } }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'capsule' }, spot: {} }, limited: {} }));
  const receipts = [...MINE, 'KEPT'].map(id => JSON.stringify(['failed-batch', id]));
  /** The case; `seen` is the last time any goal met the same message. */
  const report = (seen: number, more: readonly string[] = [], end: object = {}): void => writeFileSync(join(root, 'failure-inbox.jsonl'), `${JSON.stringify({ id: 'AAAABBBBCCCCDDDDEEEE-1', kind: 'other', ref: 'fleet:outcome', by: 'fleet-conductor', signature: 'fleet:incomplete',
    line: 'incomplete merge', count: 9, submitted: T0, lastSeen: seen, status: 'mass', mass: 'count', massAt: T0, fleetSources: [...receipts, ...more], ...end })}\n`);
  report(T0);
  const change = (id: string, patch: object): void => { const l = readLedger({ dir }); l.goals[id] = { ...(l.goals[id] ?? goal(id)), ...patch } as GoalRow; save(l); };
  const texts: Record<string, string> = {}, seeds: string[] = [];
  const place = (ms: number): string[] => {
    const sent: string[] = [];
    nodePlace({ dir, checkpoint, runId: 'sim', now: new Date(ms), policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1, batchGoalsMax: 10 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } }, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null,
      crossStatus: () => new Map(), mainSubjectsRead: () => [], mail: () => true, mergedOnMain: (pr: number) => merged.has(pr),
      seedResume: (_h: string, ck: { goal: string; head: string }) => { seeds.push(`${ck.goal} ${ck.head}`); return { ok: true, ref: 'refs/resume/sim' }; },
      launch: (_h: string, _b: string, rows: readonly { id: string; goal: string }[]) => { sent.push(...rows.map(g => g.id)); for (const g of rows) texts[g.id] = g.goal; return { ok: true, detail: 'sim' }; } } } as unknown as ConductorDeps);
    return sent.sort();
  };
  /** How the run of a goal's last batch ended, and when, as the harvest writes it. */
  const ended = (id: string, cls: string, ms: number): string => { const l = readLedger({ dir }), b = l.batches[l.goals[id]!.batch!]!; b.state = 'harvested'; b.finishedAt = at(ms); b.outcomes = [{ goal: id, class: cls }] as typeof b.outcomes; save(l); return JSON.stringify([b.id, id]); };
  return { root, dir, texts, seeds, place, report, change, ended, merged, goals: () => readLedger({ dir }).goals, trials: () => Object.values(readLedger({ dir }).goals).filter(g => g.caseTrial).map(g => g.id).sort() };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-WITHOUT-OWNER-GETS-ONE-TRIAL',
  title: 'One goal goes ahead for a case that nobody repairs',
  async run(ctx) {
    const wait = loadFleetConductorPolicy().placement.sameFailureWaitHours * HOUR, open = (name: string) => world(join(ctx.universeRoot, name), ctx.seed);
    {
      const w = open('lands');
      assert.deepEqual(w.place(T0), ['FREE'], 'the case holds its goals');
      assert.deepEqual(w.place(T0 + wait - HOUR), [], 'not before the time is over');
      w.report(T0 + wait - HOUR); // goals outside keep meeting the same message, which does not begin the time again
      const [first] = w.place(T0 + wait); assert.ok(first && MINE.includes(first), 'one goal of the case goes ahead');
      assert.deepEqual([w.trials(), w.place(T0 + wait + HOUR)], [[first], []], 'one, and no second beside it');
      w.change(first, { status: 'done', pr: 7 });
      assert.deepEqual(w.place(T0 + wait + 2 * HOUR), [], 'an open pull request has not landed');
      w.merged.add(7);
      assert.deepEqual(w.place(T0 + wait + 3 * HOUR), [...MINE.filter(id => id !== first), 'KEPT'], 'it landed, so the others go');
      assert.deepEqual(w.seeds, [`KEPT ${COPY}`], 'only the goal with a copy goes on from one');
    }
    {
      // The trial's own work goes out while the case is still open; the work of the run that failed does not. A repair has the number of its pull request in its name.
      const w = open('ships'), dir = join(w.root, 'loop-agents', 'fleet-conductor'), repair = 'LAND-REPAIR-77';
      const due = (): string[] => takeShipTicketsFromLedger({ dir, runId: 'sim', now: new Date(T0 + 2 * wait), policy: loadFleetConductorPolicy(), ports: {} } as unknown as ConductorDeps, readLedger({ dir })).map(j => j.goalId).sort();
      const [first] = (w.place(T0), w.place(T0 + wait)); assert.ok(first);
      const other = MINE.find(id => id !== first)!, ship = { host: 'sim-host', branch: 'capsule/x', tries: 0 };
      w.change(first, { status: 'ship', ship }); w.change(other, { status: 'ship', ship });
      assert.deepEqual(due(), [first], 'what the trial finished goes out');
      w.change(first, { title: 'Refund a customer payment' }); assert.deepEqual(due(), [], 'work about money stays with its case'); w.change(first, { title: first });
      w.change(other, { status: 'verified', ship: undefined }); w.change(first, { status: 'done', pr: undefined, caseTrial: undefined });
      w.change(repair, { status: 'done', pr: undefined, caseTrial: { case: 'AAAABBBBCCCCDDDDEEEE-1', at: new Date(T0 + wait).toISOString() } });
      assert.deepEqual(w.place(T0 + wait + HOUR), []); w.merged.add(77); w.change('KEPT', { title: 'Delete the API keys of a customer' });
      assert.deepEqual(w.place(T0 + wait + 2 * HOUR), MINE.filter(id => id !== first), 'the repaired pull request landed; what is about secrets waits as before');
    }
    {
      // A trial that ended with a pull request came through the steps the case is about: the others go without waiting for that landing.
      const seen = T0 + wait - HOUR, done = T0 + wait + HOUR, after = done + HOUR;
      const delivered = (name: string, stage: object, last = seen, cls = 'pr') => {
        const w = open(name); w.report(seen, [], stage); w.change('KEPT', { title: 'Delete the API keys of a customer' });
        const [first] = (w.place(T0), w.place(T0 + wait)); assert.ok(first && MINE.includes(first));
        w.ended(first, cls, done); w.change(first, { status: cls === 'pr' ? 'done' : 'autopsy', pr: undefined }); w.report(last, [], stage);
        return { w, first, others: MINE.filter(id => id !== first) };
      };
      const ship = { fleetStage: 'S8' }, a = delivered('delivers', ship);
      assert.deepEqual(a.w.place(after), a.others, 'the fault was before the pull request: the others go, what is about secrets does not');
      for (const [name, stage, last, cls] of [['after-the-pr', { fleetStage: 'S9' }], ['no-stage', {}], ['unclear-stage', { fleetStage: 'unclassified' }], ['older', ship, done + 1], ['failed', ship, seen, 'agent-fail']] as const)
        assert.deepEqual(delivered(name, stage, last, cls).w.place(after), [], `${name}: nobody goes`);
      // One of them fails of the same case: the others may still go. The second one closes the case, and one new trial goes ahead at once.
      const { w, others } = a, more = [w.ended(others[0]!, 'agent-fail', after + HOUR)]; w.change(others[0]!, { status: 'verified' });
      w.report(after + HOUR, more, ship); assert.deepEqual(w.place(after + HOUR), [], 'it failed after the release and waits');
      w.change('LATE', { status: 'verified', batch: 'failed-batch' }); more.push(JSON.stringify(['failed-batch', 'LATE'])); w.report(after + HOUR, more, ship);
      assert.deepEqual(w.place(after + 2 * HOUR), ['LATE'], 'one failure does not close the case again');
      more.push(w.ended(others[1]!, 'agent-fail', after + 3 * HOUR)); w.change(others[1]!, { status: 'verified' }); w.report(after + 3 * HOUR, more, ship);
      const next = w.place(after + 3 * HOUR); assert.equal(next.length, 1, 'two failed again: one new trial, not all of them'); assert.ok([...others, 'KEPT'].includes(next[0]!));
      assert.deepEqual(w.place(after + 4 * HOUR), [], 'and no second beside it');
    }
    {
      // Only the last run counts: one goal ran again and failed of something else, one still works or left no readable end, one is about secrets, one failed of the case last.
      const w = open('last-run'), l = readLedger({ dir: w.dir }), run = (id: string, end: object): void => { l.batches[`again-${id}`] = { id: `again-${id}`, host: 'old-host', at: new Date(T0).toISOString(), goals: [id], ...end } as never; l.goals[id]!.batch = `again-${id}`; };
      const end = (id: string) => ({ state: 'harvested', outcomes: [{ goal: id, class: 'agent-fail', reportedReason: 'implement/no-diff' }] });
      run('HELD-1', end('HELD-1')); run('HELD-2', { state: 'harvested' }); run('KEPT', end('KEPT')); l.goals.KEPT!.title = 'Delete the API keys of a customer';
      // A repair that is asked again names no run on its row: its last run is read from the runs.
      for (const id of ['HELD-1', 'HELD-3']) l.goals[id]!.batch = undefined;
      writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify(l));
      assert.deepEqual(w.place(T0), ['FREE', 'HELD-1'], 'the one whose last run ended otherwise goes');
      assert.deepEqual(w.place(T0 + HOUR), [], 'the others stay');
    }
    {
      const w = open('fails'), [first] = (w.place(T0), w.place(T0 + wait));
      assert.ok(first, 'one goal goes ahead');
      w.change(first, { status: 'autopsy' }); w.report(T0 + wait + HOUR, [JSON.stringify([w.goals()[first]!.batch, first])]);
      assert.deepEqual(w.place(T0 + 2 * wait - HOUR), [], 'the case holds for the same time again');
      const next = w.place(T0 + 2 * wait); assert.ok(next.length === 1 && next[0] !== first && MINE.includes(next[0]!), 'then another one goes ahead');
      assert.equal(failures(w.root).length, 1, 'it is still the same case');
    }
    {
      const w = open('repaired'); w.place(T0);
      w.change('BY-HAND', { status: 'placed', batch: 'other', goal: 'Repairs the failure AAAABBBBCCCCDDDDEEEE-1.' });
      assert.deepEqual(w.place(T0 + wait), [], 'a case that somebody repairs needs no trial');
      w.change('BY-HAND', { status: 'failed' });
      assert.equal(w.place(T0 + wait + HOUR).length, 1, 'the repair ended without a result');
    }
    {
      const w = open('kept'); for (const id of MINE) w.change(id, { status: 'card' });
      assert.deepEqual([w.place(T0), w.place(T0 + wait - HOUR), w.seeds], [['FREE'], [], []], 'an open case holds the goal with a copy too');
      assert.deepEqual([w.place(T0 + wait), w.trials(), w.seeds], [['KEPT'], ['KEPT'], [`KEPT ${COPY}`]], 'it becomes the trial, and its server gets the copy');
      assert.ok(w.texts.KEPT?.includes(COPY), 'its next body is told to start from the kept commit');
      assert.equal(w.goals().KEPT?.resumedFrom?.head, COPY);
    }
    {
      const w = open('closed'); w.place(T0); w.report(T0, [], { status: 'closed', proof: 'PR merged #42' });
      assert.deepEqual([w.place(T0 + HOUR), w.trials()], [[...MINE, 'KEPT'], []], 'a proved case lets all of them go at once, without a trial');
      assert.deepEqual([w.seeds, MINE.some(id => w.texts[id]?.includes(COPY)), w.texts.KEPT?.includes(COPY)], [[`KEPT ${COPY}`], false, true], 'the copy goes to its own goal only');
    }
    return { ok: true };
  },
}];

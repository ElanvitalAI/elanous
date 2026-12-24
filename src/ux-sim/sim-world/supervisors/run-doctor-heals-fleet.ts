import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import type { Row } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, takesSlot, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody } from '../../../loop-agent/runtime.js';
import { readRunTable, writeRuns } from '../../../kit/run-table/index.js';
import { noHqBatchResult } from '../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T10:43:00Z'); // the day the doctor looked at 149 fleet failures and acted on none
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString(); // not-policy: minutes to milliseconds

function doctor(root: string) {
  const card = loadCard('run-doctor'), memory = fileAgentMemory(root, card.id, card.supervisor), live = liveDeps(root);
  const clock = { ms: 0 }, claimed: string[] = [], mail: string[] = [];
  const deps: RunDoctorDeps = {
    monotonicNow: () => clock.ms, desk: () => ({ store: fileDeskStore(join(root, 'desk'), () => NOW), kinds: loadJobKinds(), prs: [] }),
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false, retry: live.retry,
    diagnoses: live.diagnoses, writeDiagnosis: live.writeDiagnosis, recordRunVisit: live.recordRunVisit, retries: live.retries, recordRetry: live.recordRetry,
    fleet: live.fleet, sendGoal: live.sendGoal, openRepair: live.openRepair, claimDone: f => { claimed.push(f.goal); return true; },
  };
  const tick = (at = NOW) => tickAgent(card, createBody({ card, stateRoot: root }, deps), { memory, post: (_k, to) => { mail.push(to); return 1; }, beat() {}, speak() {}, llm: null }, new Date(at), { clockMs: () => clock.ms });
  return { deps, clock, claimed, mail, tick };
}

type Outcome = { goal: string; class: string; cause?: string; reason: string };
function fleetWorld(root: string, o: { outcomes: (Outcome & { min: number })[]; doctored?: Record<string, string> }) {
  const dir = agentHome(root, 'fleet-conductor');
  const goals: Record<string, unknown> = {}, batches: Record<string, unknown> = {};
  o.outcomes.forEach(({ min, ...row }, i) => {
    const batch = `b${i}`, ok = row.class === 'pr';
    batches[batch] = { id: batch, host: 'body-host', at: ago(min + 20), finishedAt: ago(min), state: 'harvested', goals: [row.goal], outcomes: [{ wallMin: 20, peakRssMb: null, ...row, action: 'Do the named thing' }] };
    goals[row.goal] = { id: row.goal, version: '0.4.26', kind: 'cell', world: 'ops', priority: 'P0', title: row.goal, done: 'x', route: 'goal', why: 'x', goal: `Build ${row.goal}`, at: ago(min + 60),
      progressAt: ago(min), attempts: 1, triedHosts: [], batch, host: 'body-host', status: ok ? 'done' : 'carded', ...(ok ? { pr: 7 } : {}),
      ...(o.doctored?.[row.goal] ? { doctored: [{ at: ago(min + 90), cause: o.doctored[row.goal], way: 'again' }] } : {}) };
  });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
  return { dir, goals: goals as Record<string, Row> };
}

const scene = (id: string, title: string, check: (root: string) => Promise<unknown>): SimWorldScenario => ({ id, title, async run({ universeRoot, recorder }) {
  try { recorder.event('doctor.fleet', { id, result: await check(universeRoot) }); return { ok: true }; }
  catch (e) { return { ok: false, reason: title, diff: String(e) }; }
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('RUN-DOCTOR-HEALS-THE-FLEET', 'A failed fleet goal gets its cause, its way on and a second try', async root => {
    const no = (goal: string, cause: string, reason: string, min = 120) => ({ goal, class: 'agent-fail', cause, reason, min });
    const w = fleetWorld(root, { doctored: { TWICE: 'no-answer', 'TWICE-TOO': 'no-answer' }, outcomes: [
      no('SILENT', 'no-answer', 'agy acp ended the turn without text'), no('ON-MAIN', 'main-already-green', 'the named tests pass on main'),
      no('TWICE', 'no-answer', 'agy acp ended the turn without text'), no('TWICE-TOO', 'no-answer', 'agy acp ended the turn without text'),
      no('BIG', 'asks-to-split', 'needs-decompose'), no('ASKS', 'needs-decision', 'needs-decision: which'), no('FRESH', 'no-answer', 'no text', 3),
      no('BACK', 'no-answer', 'no text', 200), { goal: 'BACK', class: 'pr', reason: 'PR 7', min: 100 },
    ] });
    const d = doctor(root), report = await d.tick();
    assert.equal(report.error, undefined);
    assert.deepEqual([...report.acted].sort(), ['run-cancel-stale:goal:ON-MAIN', 'run-escalate:goal:TWICE', 'run-escalate:goal:TWICE-TOO', 'run-relaunch:goal:SILENT']);
    assert.equal(report.kpi, 0.14); // 1 of 7 settled failures came back; the fresh one is not counted yet
    takeGoalQueue(w.dir, w.goals, 100).settle();
    assert.equal(w.goals.SILENT!.status, 'verified');
    assert.match(w.goals.SILENT!.goal!, /^Build SILENT[\s\S]*Cause: no-answer[\s\S]*ended the turn without text/);
    assert.deepEqual(w.goals.SILENT!.triedHosts, ['body-host']);
    assert.deepEqual(w.goals.SILENT!.doctored?.map(x => [x.cause, x.way]), [['no-answer', 'again']]);
    assert.deepEqual([w.goals['ON-MAIN']!.status, d.claimed], ['failed', ['ON-MAIN']]);
    assert.deepEqual(['TWICE', 'TWICE-TOO', 'BIG', 'ASKS', 'FRESH'].map(id => w.goals[id]!.status), Array(5).fill('carded'));
    const repairs = failures(root).filter(r => r.ref === 'fleet-cause:no-answer');
    assert.deepEqual(repairs.map(r => [r.count, r.signature]), [[2, 'no-answer']]); // the same cause twice: one repair, not one per goal
    assert.deepEqual(d.mail, []);
    // The same card is not given a second way before a body has tried the first.
    assert.deepEqual((await d.tick(Date.parse(ago(-1)))).acted, []);
    return { acted: report.acted, kpi: report.kpi };
  }),
  scene('RUN-DOCTOR-ACTS-BEFORE-IT-SWEEPS', 'A slow inbox sweep no longer takes the acts of its tick', async root => {
    fleetWorld(root, { outcomes: [{ goal: 'SILENT', class: 'agent-fail', cause: 'no-answer', reason: 'no text', min: 120 }] });
    writeFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ id: 'X-0', kind: 'other', line: 'x', count: 1, submitted: NOW, status: 'new' }) + '\n');
    const d = doctor(root), order: string[] = [], send = d.deps.sendGoal!;
    d.deps.sweepInbox = async () => { order.push('sweep'); d.clock.ms += 81_000; }; // as long as it took on 12-23
    d.deps.sendGoal = (f, now) => { order.push('act'); send(f, now); };
    const report = await d.tick();
    assert.deepEqual(order, ['act', 'sweep']);
    assert.equal(report.partial, undefined);
    return order;
  }),
  scene('OBSERVE-LATE-ANSWER-STILL-ACTS', 'A late question is answered by its last value, with its time', async root => {
    const base = loadCard('run-doctor'), card = { ...base, rights: { ...base.rights, actions: ['give'], cooldownMin: 0 } };
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    let stuck = false; const seen: unknown[] = [];
    const body: AgentBody = {
      async observe(ctx) {
        const a = await ctx.ask!('hands', () => stuck ? new Promise<string[]>(() => { /* a server that never answers */ }) : ['H1'], 20);
        seen.push([a.value, a.at, a.late]);
        return { kpi: a.value ? 1 : null, subjects: (a.value ?? []).map(id => ({ id, kind: 'hand', summary: id })), facts: [] };
      },
      plan: obs => obs.subjects.map(s => ({ action: 'give', target: s.id, why: 'free' })),
      actions: { give: { describe: 'give', run: () => ({ ok: true, line: 'given' }) } },
    };
    const tick = (min: number) => tickAgent(card, body, { memory, post: () => null, beat() {}, speak() {}, llm: null }, new Date(Date.parse(ago(-min))));
    await tick(0);
    stuck = true;
    const late = await tick(5), old = await tick(30);
    assert.deepEqual(seen, [[['H1'], ago(0), false], [['H1'], ago(0), true], [null, null, true]]);
    assert.deepEqual(late.acted, ['give:H1']);
    assert.match(late.late!.join(), /used the answer of/);
    assert.deepEqual([old.acted, old.kpi], [[], null]); // too old: not measured, and never zero
    assert.match(old.late!.join(), /not measured/);
    return seen;
  }),
  scene('RUN-DOCTOR-NO-THIRD-SAME-TRY', 'A goal the conductor failed twice for one cause is repaired by cause, not sent again', async root => {
    const no = (goal: string, min: number, cause = 'no-answer') => ({ goal, class: 'agent-fail', cause, reason: 'no text', min });
    const ok = (goal: string, min: number) => ({ goal, class: 'pr', reason: 'PR 7', min });
    const w = fleetWorld(root, { outcomes: [no('CONDUCTOR-TWICE', 300), no('CONDUCTOR-TWICE', 120), no('ONCE', 130), no('OTHER-CAUSE', 300, 'push-refused'), no('OTHER-CAUSE', 125),
      no('UP-AND-DOWN', 400), ok('UP-AND-DOWN', 300), no('UP-AND-DOWN', 110, 'needs-decision')] });
    const d = doctor(root), read = d.deps.fleet!; let seen: ReturnType<typeof read> = null;
    d.deps.fleet = now => (seen = read(now));
    const look = async (min: number) => { await d.tick(Date.parse(ago(-min))); return seen; };
    const report = await d.tick();
    assert.deepEqual([...report.acted].sort(), ['run-escalate:goal:CONDUCTOR-TWICE', 'run-relaunch:goal:ONCE', 'run-relaunch:goal:OTHER-CAUSE']);
    assert.equal(report.kpi, 0); // a goal that came back and failed again is a failed goal
    // Its write waits for the conductor: no body has tried it yet, so it is nobody's failure now.
    assert.deepEqual((await look(1))!.open.map(f => f.goal).sort(), ['CONDUCTOR-TWICE', 'UP-AND-DOWN']);
    // An empty ledger is zero failures. A broken one is not measured.
    writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    assert.equal((await look(2))!.settled, 0);
    writeFileSync(join(w.dir, 'ledger.json'), '{"goals":');
    assert.equal(await look(3), null);
    return report.acted;
  }),
  scene('RUN-DOCTOR-SLOW-HANDS-DO-NOT-HIDE-THE-FLEET', 'Hands that use up the look do not take the fleet out of the tick', async root => {
    const no = (goal: string, min: number) => ({ goal, class: 'agent-fail', cause: 'no-answer', reason: 'no text', min });
    fleetWorld(root, { outcomes: [no('SILENT', 120)] });
    const d = doctor(root);
    d.deps.redGates = () => { d.clock.ms += 81_000; return []; };
    d.deps.failedRuns = () => { d.clock.ms += 81_000; return []; };
    const report = await d.tick();
    assert.deepEqual(report.acted, ['run-relaunch:goal:SILENT']);
    return report.acted;
  }),
  scene('RUN-DOCTOR-SEES-AN-ANSWER-NOT-TAKEN', 'A finished body whose answer HQ cannot take gives its seat back and is named, and a long quiet body is left alone', async root => {
    // 12-24: four bodies had answered, the board did not take their pieces, and they stood as working for up to 4 hours.
    const PARENT = 'ENT-LEDGER-UNIFY', dir = agentHome(root, 'fleet-conductor'), answer = (await noHqBatchResult(() => 0.5)).batch;
    const goal = (id: string, batch: string) => ({ id, version: '0.4.26', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: 'x', route: 'goal', why: '', goal: `Build ${id}`, status: 'placed', attempts: 0, at: ago(300), triedHosts: [], batch, host: batch });
    const batch = (id: string, goalId: string) => ({ id, host: id, goals: [goalId], at: ago(300), state: 'placed', account: null, executionPath: 'capsule', hostClass: 'fixed' });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [PARENT]: goal(PARENT, 'answered'), LONG: goal('LONG', 'long') }, batches: { answered: batch('answered', PARENT), long: batch('long', 'LONG') }, pregates: {} }));
    // The door gives no word at all, so the conductor asks again each round. LONG runs since five hours and says nothing.
    const ports = { readBatch: (_host: string, id: string) => id === 'answered' ? answer : null, cellAdd: () => false, cellRefusal: () => null, boardPredecessors: () => true, crossStatus: () => new Map([[PARENT, 'open'], ['LONG', 'open']]), mail: () => true } as unknown as ConductorPorts;
    const harvest = (min: number) => nodeHarvest({ dir, now: new Date(Date.parse(ago(min))), runId: 'sim', policy: loadFleetConductorPolicy(), ports });
    harvest(30);
    const d = doctor(root), first = readLedger({ dir }).batches;
    assert.deepEqual([first.answered!.splitPendingAt, takesSlot(first.answered!), takesSlot(first.long!)], [ago(30), false, true]);
    assert.deepEqual((await d.tick(Date.parse(ago(27)))).acted, [], 'a new one is still the conductor\'s own');
    harvest(5);
    const report = await d.tick(), l = readLedger({ dir });
    assert.deepEqual([report.acted, l.batches.answered!.splitPendingAt], [[`run-escalate:goal:${PARENT}`], ago(30)]);
    assert.deepEqual([l.goals.LONG!.status, l.batches.long!.state, l.batches.long!.splitPending], ['placed', 'placed', undefined]);
    assert.deepEqual(failures(root).filter(r => r.ref?.startsWith('fleet-cause:')).map(r => [r.signature, r.count]), [['answer-not-taken', 1]]);
    writeRuns(dir, l as never, new Date(NOW));
    assert.deepEqual(Object.fromEntries(readRunTable(root, new Date(NOW)).runs.map(r => [r.goal, r.step])), { [PARENT]: 'answered, HQ has not taken it', LONG: 'working' });
    assert.deepEqual((await d.tick(Date.parse(ago(-5)))).acted, []);   // one record, not one per look
    // The silence has an end: three hours after the answer the goal leaves with its reason, and the long body still runs.
    harvest(-140); assert.equal(readLedger({ dir }).goals[PARENT]!.status, 'placed');
    harvest(-160); const end = readLedger({ dir });
    assert.deepEqual([end.goals[PARENT]!.status === 'placed', end.batches.answered!.state, end.batches.answered!.splitPendingAt, end.goals.LONG!.status], [false, 'harvested', undefined, 'placed'], JSON.stringify(end.goals[PARENT]));
    assert.match(end.goals[PARENT]!.summary!, /split not registered at HQ/);
    return report.acted;
  }),
];

// Real conductor placement and launch; only the host, door, PR and capacity ports are synthetic.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, runLaunchJob, type BatchRow, type ConductorDeps, type ConductorPorts, type GoalRow, type LaunchJob } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'ONE-WAITING-GOAL-KEEPS-NO-SERVER';
const at = '2026-12-27T00:00:00.000Z';
const goal = (id: string, changes: Partial<GoalRow> = {}): GoalRow => ({
  id, title: id, goal: 'Task: synthetic work', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', route: 'goal',
  done: '', why: '', status: 'verified', attempts: 0, at, triedHosts: [], ...changes,
});
const reclaimed = { host: 'old', at: '2026-12-26T23:59:00.000Z' };
const repair = (n: number) => goal(`LAND-REPAIR-${n}`, { kind: 'land-repair', takenBack: reclaimed });
type Case = { hosts: string[]; goals: GoalRow[]; proof?: boolean; defer?: boolean; full?: boolean; stopped?: boolean; cap?: number; failedLaunch?: boolean; relayDown?: boolean };

async function place(root: string, c: Case) {
  const dir = join(root, 'state', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  const base = loadFleetConductorPolicy();
  const policy = { ...base, board: { ...base.board, askShare: undefined, buildShareMin: undefined, measureShare: undefined },
    mix: { ...base.mix, featureShare: 0, stageShare: undefined }, yield: { ...base.yield, explorationShare: 0, forcedCapsule: false } };
  const batches = c.stopped ? { old: { id: 'old', host: 'elsewhere', goals: ['OLD'], at, state: 'done', account: null, executionPath: 'capsule', finishedAt: at,
    outcomes: Array.from({ length: policy.environment.burstGoals }, () => ({ class: 'environment', reason: 'environment failure' })) } } : {};
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(c.goals.map(g => [g.id, g])), batches, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission', 'land-repair': 'mission' }, spot: { implement: 'mission' } }, limited: {} }));
  if (c.proof) writeFileSync(join(dir, 'spot-hand-request.json'), JSON.stringify({ host: 'proof-spot', launchedAt: at, at, expires: '2026-12-27T01:00:00Z' }));
  const calls: { host: string; goals: string[]; body: string }[] = [];
  const ports = {
    hosts: (_purpose: unknown, request?: { candidates: { host: string }[] }) => request ? request.candidates.map(x => x.host) : c.hosts,
    resourceRoom: (_host: string, n: number) => ({ cap: c.cap ?? 1, left: Math.max(0, (c.cap ?? 1) - n), slots: c.cap ?? 1 }),
    preemptible: (host: string) => host === 'proof-spot', proofAllowed: (host: string) => host === 'proof-spot',
    missionAvailable: (host: string) => host === 'login' ? { door: 'native', why: 'sim' } : host === 'ordinary' ? { door: 'none', why: 'sim' } : { door: 'relay', why: 'sim' },
    ...(c.full ? { relaySeats: () => ({ errors: [], policy: { enabled: true, order: [], backends: {} } }) } : {}),
    prepareRelayMission: () => c.relayDown ? { ok: false, why: 'lease refused' } : { ok: true, url: 'http://relay.example' },
    prView: () => ({ state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'fleet/land-repair-7', title: 'fleet: sim', labels: [] }),
    accountPin: () => ({ account: null, why: 'sim' }), mail: () => true,
    launch: (host: string, _batch: string, rows: { id: string }[], _env: unknown, kind: string) => { calls.push({ host, goals: rows.map(g => g.id), body: kind }); return c.failedLaunch ? { ok: false, detail: 'launch failed' } : { ok: true, detail: 'started' }; },
    launchMission: () => ({ ok: true, id: 'mission' }), readMission: () => ({ status: 'running', id: 'mission' }),
  } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now: new Date(at), policy, ports, runId: 'sim', ...(c.defer ? { deferLaunch: true } : {}) };
  const out = nodePlace(d);
  const jobs = (out.queuedLaunches ?? []) as LaunchJob[];
  const launched = await Promise.all(jobs.map(async job => ({ job, answer: await runLaunchJob(d, job) })));
  const rows = Object.values(readLedger(d).batches).filter((b: BatchRow) => b.id !== 'old').map(b => ({ host: b.host, goals: b.goals, body: b.executionPath === 'mission' ? 'mission' : 'child-harness' }));
  const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const held = events.filter(e => e.kind === 'execution-inspector' && Array.isArray(e.goals)).flatMap(e => e.goals.map((g: { id: string; reason: string }) => ({ host: e.host, ...g })));
  const tick = events.find(e => e.kind === 'place-tick');
  return { rows, held, calls, launched, kMax: tick.repair.kMax, waiting: Object.values(readLedger(d).goals).filter(g => g.status === 'verified').map(g => g.id) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'A waiting goal leaves its host open, and a new spot image gets one proof',
  async run(ctx) {
    const root = (name: string) => join(ctx.universeRoot, name);
    const expected = JSON.parse(readFileSync(join(import.meta.dir, CELL, 'expect.json'), 'utf8')) as {
      round: { started: unknown; held: unknown }; proof: { started: unknown; waiting: unknown }; otherHolds: string[];
    };
    const round = await place(root('round'), { hosts: ['relay', 'login'], goals: [repair(7), goal('ASK', { askRunId: 'ask', askHost: 'relay' })] });
    assert.deepEqual(round.rows, expected.round.started);
    assert.deepEqual(round.held, expected.round.held);
    const all = await place(root('all-wait'), { hosts: ['relay'], goals: [repair(1), repair(2)] });
    assert.deepEqual(all.rows, []); assert.deepEqual(all.held.map(g => g.id), ['LAND-REPAIR-1', 'LAND-REPAIR-2']);
    const bound = await place(root('bound'), { hosts: ['relay'], goals: Array.from({ length: 20 }, (_, i) => repair(i + 1)) });
    assert.equal(bound.held.length, bound.kMax); assert.equal(bound.waiting.length, 20); assert.equal(bound.rows.length, 0);
    const split = await place(root('split'), { hosts: ['relay'], stopped: true, goals: [goal('SPLIT', { splitTried: at, attempts: 1, takenBack: reclaimed }), goal('NEXT', { askRunId: 'ask' })] });
    assert.deepEqual(split.held, [{ host: 'relay', id: 'SPLIT', reason: 'split body stopped' }]);
    assert.deepEqual(split.rows, [{ host: 'relay', goals: ['NEXT'], body: 'mission' }]);
    const seats = await place(root('seats'), { hosts: ['relay'], full: true, goals: [goal('WAIT'), goal('SPLIT', { splitTried: at, attempts: 1 })] });
    assert.deepEqual(seats.held, [{ host: 'relay', id: 'WAIT', reason: 'relay seats full' }]);
    assert.deepEqual(seats.rows, [{ host: 'relay', goals: ['SPLIT'], body: 'child-harness' }]);
    const lease = await place(root('lease'), { hosts: ['relay'], relayDown: true, goals: [goal('WAIT'), goal('SPLIT', { splitTried: at, attempts: 1 })] });
    assert.deepEqual(lease.held, [{ host: 'relay', id: 'WAIT', reason: 'no mission door' }]);
    assert.deepEqual(lease.rows, [{ host: 'relay', goals: ['SPLIT'], body: 'child-harness' }]);
    const clock = await place(root('clock'), { hosts: ['relay'], goals: [goal('CLOCK', { clockResume: true }), goal('NEXT')] });
    assert.deepEqual(clock.held, [{ host: 'relay', id: 'CLOCK', reason: 'clock ran out' }]);
    assert.deepEqual(clock.rows, [{ host: 'relay', goals: ['NEXT'], body: 'mission' }]);
    const proof = await place(root('proof'), { hosts: [], proof: true, defer: true, cap: 4, goals: [goal('PROOF'), goal('EXTRA')] });
    assert.deepEqual(proof.rows, expected.proof.started);
    assert.equal(proof.launched.length, 1); assert.equal(proof.launched[0]!.answer.result.ok, true);
    assert.deepEqual(proof.calls, [{ host: 'proof-spot', goals: ['PROOF'], body: 'child-harness' }]);
    assert.deepEqual(proof.waiting, expected.proof.waiting);
    const failedProof = await place(root('failed-proof'), { hosts: [], proof: true, cap: 4, failedLaunch: true, goals: [goal('PROOF'), goal('EXTRA')] });
    assert.equal(failedProof.calls.length, 1);
    assert.deepEqual([seats.held[0]!.reason, split.held[0]!.reason, clock.held[0]!.reason], expected.otherHolds);
    const ordinary = await place(root('ordinary'), { hosts: ['ordinary'], goals: [goal('ORDINARY')] });
    assert.deepEqual(ordinary.rows, []); assert.deepEqual(ordinary.calls, []);
    const onlyAsk = await place(root('proof-ask'), { hosts: [], proof: true, goals: [goal('ASK-ONLY', { askRunId: 'ask' })] });
    assert.deepEqual(onlyAsk.rows, []); assert.deepEqual(onlyAsk.calls, []);
    // The launch-time guard also refuses an ordinary child job if it is presented directly.
    const job = proof.launched[0]!.job;
    const guard = await runLaunchJob({ dir: join(root('proof'), 'state', 'fleet-conductor'), now: new Date(at), policy: { ...loadFleetConductorPolicy(), yield: { ...loadFleetConductorPolicy().yield, explorationShare: 0, forcedCapsule: false } }, ports: { launchMission: () => ({ ok: true, id: 'm' }), missionAvailable: () => ({ door: 'none', why: 'sim' }), launch: () => { throw new Error('ordinary child started'); } } as unknown as ConductorPorts, runId: 'sim' }, { ...job, proofRoute: undefined });
    assert.equal(guard.result.ok, false); assert.match(guard.result.detail, /capsule launch path disabled/);
    ctx.recorder.event('round', { hosts: round.rows, held: round.held });
    ctx.recorder.event('edges', { all: all.held, bound: { draws: bound.held.length, kMax: bound.kMax, waiting: bound.waiting.length }, split: split.held, seats: seats.held, clock: clock.held });
    ctx.recorder.event('proof', { hosts: proof.rows, calls: proof.calls, waiting: proof.waiting, ordinary: ordinary.rows });
    return { ok: true };
  },
}];

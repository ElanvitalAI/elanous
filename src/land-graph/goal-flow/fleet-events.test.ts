import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../loops/trigger-events.js';
import { elanGoalId } from '../../kit/fleet-conductor/external-goal.js';
import { liveRepairConductorFleet } from '../../kit/elan-implement/live.js';
import { landRepairUnitGoal } from '../../kit/elan-organ/form-source.js';
import { nodeHarvest, loadFleetConductorPolicy, type ConductorPorts } from '../../kit/fleet-conductor/graph-nodes.js';
import { emitFleetTriggerEvent, fleetEventKey, isGoalHumanStopped, readFleetTriggerEvents, validateFleetEvent, type FleetGraphEvent } from './fleet-events.js';
import { loadFlowPolicy, type FlowPorts, type FlowRow } from './index.js';
import { liveFlowPorts, runGoal, runGoalFlow } from './live.js';

function withTempRoot(fn: (root: string) => Promise<void> | void): Promise<void> | void {
  const root = mkdtempSync(join(tmpdir(), 'fleet-graph-events-'));
  const done = () => rmSync(root, { recursive: true, force: true });
  try { const res = fn(root); return res instanceof Promise ? res.finally(done) : (done(), undefined); }
  catch (e) { done(); throw e; }
}

test('validateFleetEvent rejects unknown, missing goal, missing why, and invalid timestamp', () => {
  expect(validateFleetEvent(null).ok).toBe(false);
  expect(validateFleetEvent({ type: 'unknown', goal: 'G1', why: 'w', at: '2026-12-23T00:00:00Z' }).ok).toBe(false);
  expect(validateFleetEvent({ type: 'spot-reclaim', goal: '', why: 'w', at: '2026-12-23T00:00:00Z' }).ok).toBe(false);
  expect(validateFleetEvent({ type: 'spot-reclaim', goal: 'G1', why: '  ', at: '2026-12-23T00:00:00Z' }).ok).toBe(false);
  expect(validateFleetEvent({ type: 'spot-reclaim', goal: 'G1', why: 'w', at: 'not-a-date' }).ok).toBe(false);
  expect(validateFleetEvent({ type: 'install', goal: 'G1', why: 'new build', at: '2026-12-23T00:00:00Z' }).ok).toBe(true);
});

test('readFleetTriggerEvents surfaces broken lines and unknown fleet topics without returning ok', () => withTempRoot((root) => {
  const ledger = triggerEventLedgerPath(root);
  mkdirSync(join(ledger, '..'), { recursive: true });
  emitFleetTriggerEvent(root, { eventId: 'ev-1', type: 'spot-reclaim', goal: 'G1', why: 'notice', at: '2026-12-23T00:00:00Z' });
  appendTriggerEvent(ledger, 'fleet.body-ended', { batches: 'b1', count: 1 }, new Date('2026-12-23T00:01:00Z'));
  writeFileSync(ledger, `${readFileSync(ledger, 'utf8')}{broken json\n{"id":"u1","at":"2026-12-23T00:02:00Z","topic":"fleet.unknown","goal":"G1","why":"x"}\n`);
  const res = readFleetTriggerEvents(root, 'G1', new Set());
  expect(res.events.map(e => e.type)).toEqual(['spot-reclaim']);
  expect(res.errors.length).toBe(2);
}));

test('unknown event and oldBodyStopped error fail closed to person', () => withTempRoot(async (root) => {
  const policy = loadFlowPolicy();
  expect(policy.fleetEvents.oldBodyWaitMs).toBeGreaterThan(0);
  const make = (events: FleetGraphEvent[], extra: Partial<FlowPorts> = {}) => {
    let clock = 0; const rows: FlowRow[] = []; const queue = [...events];
    const ports: FlowPorts = {
      goalId: 'G-EDGE', implemented: async () => undefined, headOf: async () => 'a'.repeat(40),
      gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null, seats: async () => {},
      landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
      fleetEvents: async () => queue.length ? [queue.shift()!] : [], oldBodyStopped: async () => { throw new Error('read error'); },
      rows: () => rows, record: r => rows.push(r), now: () => clock, sleep: async ms => { clock += ms; }, ...extra,
    };
    return { ports, rows };
  };
  const unk = make([{ type: 'unknown' as FleetGraphEvent['type'], goal: 'G-EDGE', why: 'bad', at: '2026-12-23T00:00:00Z' }]);
  const rUnk = await runGoalFlow(unk.ports, false);
  expect([rUnk.green, rUnk.run.path.at(-1), unk.rows.at(-1)?.code]).toEqual([false, 'person', 'unknown-event']);
  let picked = 0;
  const errOld = make([{ eventId: 'd-1', type: 'host-disconnect', goal: 'G-EDGE', why: '2 misses', at: '2026-12-23T00:00:00Z' }], { pickBody: async () => { picked++; } });
  const rErr = await runGoalFlow(errOld.ports, false);
  expect([rErr.green, rErr.run.path.at(-1), picked]).toEqual([false, 'person', 0]);
  expect([errOld.rows.some(r => r.code === 'old-body-unconfirmed'), isGoalHumanStopped(errOld.rows, 'G-EDGE'), fleetEventKey({ type: 'install', goal: 'G1', why: 'v2', at: '2026-12-23T00:00:00Z' }).length, existsSync(root)]).toEqual([true, false, 24, true]);
}));

test('Finding 1: liveFlowPorts uses canonical GoalRow.id matching conductor events', () => withTempRoot(async (root) => {
  const goalText = 'CELL-REAL-42: Fix fleet events\nsecond line details';
  const canonicalId = elanGoalId('goal-to-main', goalText.split('\n')[0]!.slice(0, 40));
  expect(canonicalId).not.toBe(goalText.split('\n')[0]!.trim());
  emitFleetTriggerEvent(root, { eventId: 'ev-canon-1', type: 'spot-reclaim', goal: canonicalId, why: 'spot notice', at: '2026-12-23T00:01:00Z', host: 'spot-1' });
  const ports = liveFlowPorts(root, root, { goal: goalText }, 'run-canon');
  expect(ports.goalId).toBe(canonicalId);
  const events = await ports.fleetEvents!();
  expect(events.map(e => e.eventId)).toEqual(['ev-canon-1']);
}));

test('a live wrapper yields an unread event to the goal graph', () => withTempRoot(async root => {
  const ports = liveFlowPorts(root, root, { goal: 'A sufficiently detailed goal for wrap event testing' }, 'wrap-event');
  emitFleetTriggerEvent(root, { eventId: 'wrap-stop', type: 'human-stop', goal: ports.goalId!, why: 'operator stop', at: '2026-12-23T00:00:00Z' });
  expect(await ports.wrap!.step('work')).toBe('fleet event awaiting goal graph');
  expect((await ports.fleetEvents!()).map(e => e.eventId)).toEqual(['wrap-stop']);
}));

test('an event arriving during wrap is routed before implementation or gates', () => withTempRoot(async () => {
  const rows: FlowRow[] = [], queue: FleetGraphEvent[] = [];
  let workCalls = 0, implemented = 0, cleanup = 0;
  const ports: FlowPorts = {
    goalId: 'G-WRAP',
    wrap: { acts: [], record: () => {}, repair: async () => null, step: async name => {
      if (name === 'work') {
        workCalls++;
        queue.push({ eventId: 'during-wrap', type: 'human-stop', goal: 'G-WRAP', why: 'stop', at: '2026-12-23T00:00:00Z' });
        return 'fleet event awaiting goal graph';
      }
      return null;
    } },
    fleetEvents: async () => queue.splice(0), harvestCleanup: async () => { cleanup++; },
    implemented: async () => { implemented++; return 77; }, headOf: async () => 'a'.repeat(40),
    gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null, seats: async () => {},
    landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
    rows: () => rows, record: row => rows.push(row), now: () => 0, sleep: async () => {},
  };
  const result = await runGoalFlow(ports, false);
  expect(result.green).toBe(false);
  expect(result.run.path.at(-1)).toBe('person');
  expect([workCalls, cleanup, implemented]).toEqual([1, 1, 0]);
  expect(rows.some(row => row.node === 'harvest-cleanup' && row.eventId === 'during-wrap' && row.outcome === 'ok')).toBe(true);
}));

test('Finding 2: harvestCleanup fails closed on stop/collect error without recording ok or person', () => withTempRoot(async (root) => {
  let clock = 0; const rows: FlowRow[] = [];
  const queue: FleetGraphEvent[] = [{ eventId: 'ev-hc-fail', type: 'human-stop', goal: 'G-HC', why: 'OP stop', at: '2026-12-23T00:00:00Z' }];
  const ports: FlowPorts = {
    goalId: 'G-HC', implemented: async () => undefined, headOf: async () => 'a'.repeat(40),
    gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null, seats: async () => {},
    landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
    fleetEvents: async () => queue.length ? [queue.shift()!] : [],
    harvestCleanup: async () => { throw new Error('stop refused: lock held'); },
    rows: () => rows, record: r => rows.push(r), now: () => clock, sleep: async ms => { clock += ms; },
  };
  const res = await runGoalFlow(ports, false);
  expect(res.green).toBe(false);
  expect(res.run.path.at(-1)).toBe('failed');
  expect(rows.some(r => r.node === 'harvest-cleanup' && r.outcome === 'ok')).toBe(false);
  expect(rows.some(r => r.node === 'harvest-cleanup' && r.outcome === 'fail' && r.code === 'harvest-cleanup-failed')).toBe(true);

  const ledgerDir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(ledgerDir, { recursive: true });
  const goalText = 'CELL-HC-LIVE: stop me';
  const id = elanGoalId('goal-to-main', goalText);
  writeFileSync(join(ledgerDir, 'ledger.json'), JSON.stringify({
    goals: { [id]: { id, version: 'elan', kind: 'implement', world: 'ops', priority: 'P0', title: goalText, done: 'd', route: 'goal', why: 'w', status: 'placed', attempts: 1, at: '2026-12-23T00:00:00Z', triedHosts: ['spot-1'], host: 'spot-1' } },
    batches: {},
  }));
  let liveClock = 0;
  const livePorts = liveFlowPorts(root, root, { goal: goalText }, 'run-hc');
  (livePorts as { now: () => number; sleep: (ms: number) => Promise<void> }).now = () => liveClock;
  (livePorts as { sleep: (ms: number) => Promise<void> }).sleep = async (ms: number) => { liveClock += ms; };
  await expect(livePorts.harvestCleanup!({ eventId: 'ev-hc-2', type: 'human-stop', goal: id, why: 'OP stop', at: '2026-12-23T00:00:00Z' })).rejects.toThrow();
}));

test('Finding 3: oldBodyStopped recovers persisted worker and wait-old-body does not skip pick-body on restart', () => withTempRoot(async (root) => {
  const goalText = 'CELL-RESTART-3: recover body';
  const id = elanGoalId('goal-to-main', goalText);
  const ledgerDir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(ledgerDir, { recursive: true });
  writeFileSync(join(ledgerDir, 'ledger.json'), JSON.stringify({
    goals: { [id]: { id, version: 'elan', kind: 'implement', world: 'ops', priority: 'P0', title: goalText, done: 'd', route: 'goal', why: 'w', status: 'placed', attempts: 1, at: '2026-12-23T00:00:00Z', triedHosts: ['spot-1'], host: 'spot-1' } },
    batches: {},
  }));
  const ports = liveFlowPorts(root, root, { goal: goalText }, 'run-restart');
  const ev: FleetGraphEvent = { eventId: 'ev-disc-restart', type: 'host-disconnect', goal: id, why: '2 ticks', at: '2026-12-23T00:01:00Z', host: 'spot-1' };
  expect(await ports.oldBodyStopped!(ev)).toBe(false);

  const rows: FlowRow[] = [
    { at: '2026-12-23T00:01:00Z', node: 'wait-old-body', outcome: 'ok', code: 'host-disconnect', goal: 'G-RETRY', eventId: 'ev-disc-crash', sec: 1 },
  ];
  let clock = 0, picked = 0, polls = 0;
  const queue: FleetGraphEvent[] = [{ eventId: 'ev-disc-crash', type: 'host-disconnect', goal: 'G-RETRY', why: '2 ticks', at: '2026-12-23T00:01:00Z' }];
  const retryPorts: FlowPorts = {
    goalId: 'G-RETRY', implemented: async () => (++polls >= 1 && picked > 0 ? 77 : undefined),
    headOf: async () => 'a'.repeat(40), gate: async () => ({ ok: true, evidence: 'pass' }),
    repair: async () => null, seats: async () => {},
    landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
    fleetEvents: async () => queue.length ? [queue.shift()!] : [],
    oldBodyStopped: async () => true,
    pickBody: async () => { picked++; },
    rows: () => rows, record: r => rows.push(r), now: () => clock, sleep: async ms => { clock += ms; },
  };
  const r = await runGoalFlow(retryPorts, false);
  expect([r.green, picked]).toEqual([true, 1]);
}));

test('Finding 4: isGoalHumanStopped is scoped strictly per goal in shared ledger', () => withTempRoot(async () => {
  const rows: FlowRow[] = [
    { at: '2026-12-23T00:00:00Z', node: 'harvest-cleanup', outcome: 'ok', code: 'human-stop', goal: 'CELL-A', sec: 0 },
    { at: '2026-12-23T00:00:01Z', node: 'harvest-cleanup', outcome: 'ok', code: 'human-stop', sec: 0 },
  ];
  expect(isGoalHumanStopped(rows, 'CELL-A')).toBe(true);
  expect(isGoalHumanStopped(rows, 'CELL-B')).toBe(false);
  expect(isGoalHumanStopped(rows, '')).toBe(false);
  expect(isGoalHumanStopped(rows, undefined)).toBe(false);

  let clock = 0;
  const make = (goalId?: string, pr?: number): FlowPorts => ({
    ...(goalId ? { goalId } : {}),
    implemented: async () => pr ?? 88, headOf: async () => 'b'.repeat(40),
    gate: async () => ({ ok: true, evidence: 'pass' }), repair: async () => null, seats: async () => {},
    landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
    rows: () => rows, record: r => rows.push(r), now: () => clock, sleep: async ms => { clock += ms; },
  });
  expect((await runGoalFlow(make('CELL-B'), false)).green).toBe(true);
  expect((await runGoalFlow(make(undefined, 99), false)).green).toBe(true);
}));

test('Finding 5: maxEventsPerGoal (32) holds across single run and restarts without max_visits cap', () => withTempRoot(async () => {
  const mkEvents = (prefix: string, count: number): FleetGraphEvent[] => Array.from({ length: count }, (_, i) => ({
    eventId: `${prefix}-${i + 1}`, type: 'spot-reclaim' as const, goal: 'G-CAP', why: `notice ${i + 1}`, at: `2026-12-23T00:${String(i).padStart(2, '0')}:00Z`,
  }));
  const singleRows: FlowRow[] = [];
  let clock = 0, singlePicked = 0;
  const singleQueue = mkEvents('single', 32);
  const singlePorts: FlowPorts = {
    goalId: 'G-CAP', implemented: async () => (singleQueue.length ? undefined : 101),
    headOf: async () => 'c'.repeat(40), gate: async () => ({ ok: true, evidence: 'pass' }),
    repair: async () => null, seats: async () => {},
    landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
    fleetEvents: async () => singleQueue.length ? [singleQueue.shift()!] : [],
    pickBody: async () => { singlePicked++; },
    rows: () => singleRows, record: r => singleRows.push(r), now: () => clock, sleep: async ms => { clock += ms; },
  };
  const rSingle = await runGoalFlow(singlePorts, false);
  expect([rSingle.green, singlePicked]).toEqual([true, 32]);

  const multiRows: FlowRow[] = [];
  const runBatch = async (evs: FleetGraphEvent[]) => {
    const q = [...evs];
    const ports: FlowPorts = {
      goalId: 'G-MULTI', implemented: async () => (q.length ? undefined : 102),
      headOf: async () => 'd'.repeat(40), gate: async () => ({ ok: true, evidence: 'pass' }),
      repair: async () => null, seats: async () => {},
      landed: async () => ({ ok: true, landed: false, evidence: '' }), confirm: async () => ({ ok: true, evidence: '' }),
      fleetEvents: async () => q.length ? [q.shift()!] : [],
      pickBody: async () => {},
      rows: () => multiRows, record: r => multiRows.push(r), now: () => clock, sleep: async ms => { clock += ms; },
    };
    return runGoalFlow(ports, false);
  };
  expect((await runBatch(mkEvents('m1', 20).map(e => ({ ...e, goal: 'G-MULTI' })))).green).toBe(true);
  expect((await runBatch(mkEvents('m2', 12).map(e => ({ ...e, goal: 'G-MULTI' })))).green).toBe(true);
  const rOver = await runBatch(mkEvents('m3', 1).map(e => ({ ...e, goal: 'G-MULTI' })));
  expect([rOver.green, rOver.run.path.at(-1), multiRows.at(-1)?.code]).toEqual([false, 'person', 'max-events']);
}));

test('live spawn retains the caller completion condition and the predicted goal id', () => withTempRoot(async root => {
  const fleet = liveRepairConductorFleet(root);
  const req = { target: 'child-harness' as const, owner: 'goal-to-main', goal: 'Build the required report', params: { elan: 'goal-to-main', done: 'The report is checked' } };
  expect(fleet.goalIdFor(req)).toBe('ELAN-GOAL-TO-MAIN-BUILD-THE-REQUIRED-REPORT');
  const result = await fleet.spawn(req);
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.refused);
  expect(result.workerId).toBe('conductor:ELAN-GOAL-TO-MAIN-BUILD-THE-REQUIRED-REPORT');
  const ledger = JSON.parse(readFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), 'utf8'));
  expect(ledger.goals['ELAN-GOAL-TO-MAIN-BUILD-THE-REQUIRED-REPORT'].done).toBe('The report is checked');
}));

test('runGoal restarts a terminated goal instead of collecting its old worker', () => withTempRoot(async root => {
  const goal = 'Repair src/land-graph/goal-flow/live.ts for a new request';
  const fleet = liveRepairConductorFleet(root);
  const request = { target: 'child-harness' as const, owner: 'goal-to-main', goal, params: { elan: 'goal-to-main' } };
  const first = await fleet.spawn(request);
  if (!first.ok) throw new Error(first.refused);
  const id = fleet.goalIdFor(request);
  const file = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
  const ledger = JSON.parse(readFileSync(file, 'utf8'));
  ledger.goals[id].status = 'done';
  ledger.goals[id].summary = 'old result';
  ledger.goals[id].pr = 42;
  writeFileSync(file, JSON.stringify(ledger));
  const walkLedger = join(root, 'land-graph', 'goal-to-main.jsonl');
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(walkLedger, JSON.stringify({ node: 'worker-spawn', outcome: 'ok', at: '2026-12-23T00:00:00Z', sec: 0, requestGoal: id, goal: id, worker: first.workerId }) + '\n');
  const result = await runGoal(root, root, { goal }, false, { exec: async () => ({ rc: 1, out: '', err: 'fixture: no worktree' }) });
  const after = JSON.parse(readFileSync(file, 'utf8')).goals[id];
  expect(after.status).toBe('verified');
  expect(after.pr).toBeUndefined();
  expect(after.summary).toBeUndefined();
  expect(result.pr).toBe(0);
  await runGoal(root, root, { goal }, false, { exec: async () => ({ rc: 1, out: '', err: 'fixture: no worktree' }) });
  const spawns = readFileSync(walkLedger, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.node === 'worker-spawn');
  expect(spawns).toHaveLength(2);
  expect(JSON.parse(readFileSync(file, 'utf8')).goals[id].status).toBe('verified');
}));

test('runGoal restarts settled ledger-only goals without a walk record', () => withTempRoot(async root => {
  for (const status of ['done', 'failed', 'card', 'carded']) {
    const goal = `Repair ${status}: src/land-graph/goal-flow/live.ts`;
    const fleet = liveRepairConductorFleet(root);
    const request = { target: 'child-harness' as const, owner: 'goal-to-main', goal, params: { elan: 'goal-to-main' } };
    const first = await fleet.spawn(request);
    if (!first.ok) throw new Error(first.refused);
    const id = fleet.goalIdFor(request);
    const file = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
    const ledger = JSON.parse(readFileSync(file, 'utf8'));
    ledger.goals[id].status = status;
    ledger.goals[id].summary = 'previous result';
    writeFileSync(file, JSON.stringify(ledger));
    await runGoal(root, root, { goal }, false, { exec: async () => ({ rc: 1, out: '', err: 'fixture: no worktree' }) });
    const restarted = JSON.parse(readFileSync(file, 'utf8')).goals[id];
    expect(restarted.status).toBe('verified');
    expect(restarted.summary).toBeUndefined();
  }
}));

test('repair goal event uses the id allocated by the actual conductor spawn', () => withTempRoot(async root => {
  const goal = landRepairUnitGoal(42, 'a'.repeat(40), 'conflict', 'repair');
  const spawned = await liveRepairConductorFleet(root).spawn({ target: 'child-harness', owner: 'goal-to-main', goal, params: { elan: 'goal-to-main' } });
  expect(spawned.ok).toBe(true);
  if (!spawned.ok) throw new Error(spawned.refused);
  const id = spawned.workerId.replace(/^conductor:/, '').split(/[@#]/)[0]!;
  emitFleetTriggerEvent(root, { eventId: 'repair-event', type: 'spot-reclaim', goal: id, why: 'notice', at: '2026-12-23T00:00:00Z' });
  const ports = liveFlowPorts(root, root, { goal }, 'repair-test');
  expect(ports.goalId).toBe(id);
  expect((await ports.fleetEvents!()).map(e => e.eventId)).toEqual(['repair-event']);
}));

test('human stop with no identifiable worker cannot claim cleanup', () => withTempRoot(async root => {
  const ledger = join(root, 'land-graph', 'goal-to-main.jsonl');
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(ledger, JSON.stringify({ node: 'implement', outcome: 'waiting', worker: 'conductor:OTHER', at: '2026-12-23T00:00:00Z', sec: 0 }) + '\n');
  const ports = liveFlowPorts(root, root, { goal: 'missing worker' }, 'missing');
  await expect(ports.harvestCleanup!({ type: 'human-stop', goal: ports.goalId!, why: 'stop', at: '2026-12-23T00:00:00Z' })).rejects.toThrow();
}));

test('disconnect checks the old batch even after the goal moves to a new one', () => withTempRoot(async root => {
  const goal = 'old body';
  const id = elanGoalId('goal-to-main', goal);
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, status: 'done', batch: 'new', previousRepairs: [] } }, batches: {
    old: { id: 'old', host: 'old-host', goals: [id], state: 'placed', at: '2026-12-23T00:00:00Z' },
    new: { id: 'new', host: 'new-host', goals: [id], state: 'done', at: '2026-12-23T00:01:00Z' },
  } }));
  const ports = liveFlowPorts(root, root, { goal }, 'restart-old');
  const ev: FleetGraphEvent = { type: 'host-disconnect', goal: id, why: 'lost', at: '2026-12-23T00:00:00Z', host: 'old-host', batch: 'old' };
  expect(await ports.oldBodyStopped!(ev)).toBe(false);
  const file = join(dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(file, 'utf8'));
  ledger.batches.old.state = 'lost';
  writeFileSync(file, JSON.stringify(ledger));
  expect(await ports.oldBodyStopped!(ev)).toBe(false);
  ledger.batches.old.oldBodyStoppedAt = '2026-12-23T00:02:00Z';
  writeFileSync(file, JSON.stringify(ledger));
  expect(await ports.oldBodyStopped!(ev)).toBe(true);
  expect(await ports.oldBodyStopped!({ ...ev, batch: 'missing' })).toBe(false);
}));

test('live graph refuses human stop when worker identity is unavailable', () => withTempRoot(async root => {
  const ports = liveFlowPorts(root, root, { goal: 'no worker' }, 'live-stop');
  emitFleetTriggerEvent(root, { eventId: 'live-stop', type: 'human-stop', goal: ports.goalId!, why: 'stop', at: '2026-12-23T00:00:00Z' });
  const result = await runGoalFlow(ports, false);
  expect(result.green).toBe(false);
  expect(result.run.path.at(-1)).toBe('failed');
  expect(ports.rows().some(r => r.node === 'harvest-cleanup' && r.outcome === 'ok')).toBe(false);
}));

test('live graph waits on the recorded old batch after restart', () => withTempRoot(async root => {
  const goal = 'old batch after restart';
  const ports = liveFlowPorts(root, root, { goal }, 'live-disconnect');
  const id = ports.goalId!;
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, status: 'done', batch: 'new' } }, batches: { old: { id: 'old', host: 'old-host', goals: [id], state: 'placed' } } }));
  emitFleetTriggerEvent(root, { eventId: 'old-batch', type: 'host-disconnect', goal: id, why: 'lost', at: '2026-12-23T00:00:00Z', host: 'old-host', batch: 'old' });
  let clock = 0;
  const flowPorts: FlowPorts = { ...ports, now: () => clock, sleep: async ms => { clock += ms; } };
  const result = await runGoalFlow(flowPorts, false);
  expect(result.green).toBe(false);
  expect(result.refusal?.code).toBe('old-body-unconfirmed');
  expect(ports.rows().some(r => r.node === 'pick-body' && r.eventId === 'old-batch')).toBe(false);
}));

test('conductor disconnect publisher reaches the live goal graph with the spawned goal and old batch', () => withTempRoot(async root => {
  const goal = 'actual conductor disconnect';
  const spawned = await liveRepairConductorFleet(root).spawn({ target: 'child-harness', owner: 'goal-to-main', goal, params: { elan: 'goal-to-main' } });
  if (!spawned.ok) throw new Error(spawned.refused);
  const id = spawned.workerId.replace(/^conductor:/, '').split(/[@#]/)[0]!;
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  const file = join(dir, 'ledger.json');
  const ledger = JSON.parse(readFileSync(file, 'utf8'));
  const at = new Date('2026-12-23T00:00:00Z');
  ledger.goals[id].status = 'placed'; ledger.goals[id].batch = 'old'; ledger.goals[id].host = 'host-a';
  ledger.batches = {};
  ledger.batches.old = { id: 'old', host: 'host-a', goals: [id], at: at.toISOString(), state: 'placed', account: null };
  writeFileSync(file, JSON.stringify(ledger));
  const policy = loadFleetConductorPolicy();
  const ports = { hosts: () => ['host-a'], readBatch: () => ({ unreachable: 'timeout' }) } as unknown as ConductorPorts;
  for (let i = 0; i < policy.placement.unreachableTicks; i++) nodeHarvest({ dir, runId: `test-${i}`, now: new Date(+at + (policy.placement.bodyLease.oldBuildMin + i + 1) * 60_000), policy, ports });
  const live = liveFlowPorts(root, root, { goal }, 'publisher-test');
  const events = await live.fleetEvents!();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ goal: id, type: 'host-disconnect', host: 'host-a', batch: 'old' });
  expect(await live.oldBodyStopped!(events[0]!)).toBe(true);
}));

test('live human stop cancels an unplaced spawned goal before recording cleanup', () => withTempRoot(async root => {
  const goal = 'queued goal to stop';
  const spawned = await liveRepairConductorFleet(root).spawn({ target: 'child-harness', owner: 'goal-to-main', goal, params: { elan: 'goal-to-main' } });
  if (!spawned.ok) throw new Error(spawned.refused);
  const ports = liveFlowPorts(root, root, { goal }, 'queued-stop');
  emitFleetTriggerEvent(root, { eventId: 'queued-stop', type: 'human-stop', goal: ports.goalId!, why: 'stop', at: '2026-12-23T00:00:00Z' });
  const result = await runGoalFlow(ports, false);
  expect(result.run.path.at(-1)).toBe('person');
  expect(ports.rows().some(r => r.node === 'harvest-cleanup' && r.outcome === 'ok')).toBe(true);
  const ledger = JSON.parse(readFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), 'utf8'));
  expect(ledger.goals[ports.goalId!].status).toBe('failed');
}));

test('a harvested body with no cleanup receipt cannot complete human stop', () => withTempRoot(async root => {
  const goal = 'harvest without cleanup receipt';
  const id = elanGoalId('goal-to-main', goal);
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, status: 'done', batch: 'old', host: 'host-a' } }, batches: { old: { id: 'old', host: 'host-a', goals: [id], state: 'harvested' } } }));
  const ports = liveFlowPorts(root, root, { goal }, 'cleanup-receipt');
  await expect(ports.harvestCleanup!({ type: 'human-stop', goal: id, why: 'stop', at: '2026-12-23T00:00:00Z' })).rejects.toThrow('cleanup');
}));

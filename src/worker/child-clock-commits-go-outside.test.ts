import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodePass, nodePlace, nodePregate, readLedger, type ConductorPorts } from '../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript } from '../kit/fleet-conductor/index.js';
import { readCapsuleStageTimings, findGraphWalkByPid } from './child-harness-graph.js';
import { clockCheckPlan } from '../kit/fleet-conductor/clock-goal-check.js';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';

const head = 'a'.repeat(40);
function harvest(summary: string, viewHead = head, red = false) {
  const dir = mkdtempSync(join(tmpdir(), 'clock-harvest-'));
  try {
    const now = new Date('2026-12-24T06:00:00Z');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: {
      id: 'G', title: 'G', version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'test passes',
      // 출처: #45243 · registerManualShipBatch starts a freshly registered goal with zero attempts.
      route: 'goal', why: '', status: 'placed', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'b', host: 'h',
    } }, batches: { b: { id: 'b', host: 'h', goals: ['G'], at: now.toISOString(), state: 'placed', account: null } }, pregates: {} }));
    const ports = { hosts: () => ['h'], preemptible: () => false,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'timeout', summary }] }),
      prView: () => ({ state: 'OPEN', head: viewHead, branch: 'capsule/x', isDraft: true }),
      pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }),
      pregateStart: () => ({ ok: true, detail: 'started' }),
      pregatePoll: () => ({ rc: 1, lastLine: JSON.stringify({ status: 'RED', head, receipt: '/sim/receipt.json', receiptSha256: 'deadbeef' }) }),
    } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d);
    if (red) { nodePregate(d); nodePregate(d); }
    return readLedger(d);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('timeout with no saved work remains a failure', () => {
  const goal = harvest('goal timeout · nothing to salvage').goals.G!;
  expect(goal.status).toBe('autopsy');
  expect(goal.pr).toBeUndefined();
});

test('a red check schedules a mission from exactly the saved head', () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`, head, true);
  expect(ledger.goals.G?.status).toBe('verified');
  expect(ledger.goals.G?.clockResume).toBe(true);
  expect(ledger.goals.G?.clockHead?.head).toBe(head);
  expect(ledger.pregates['50005']?.state).toBe('handled');
});

test('timeout with a committed head continues to an outer check before completion', () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x · CHILD_RESULT G pr=50005 head=${head}`);
  const goal = ledger.goals.G!;
  expect(['done', 'ship', 'autopsy', 'failed']).not.toContain(goal.status);
  expect(JSON.stringify(goal)).toContain(head);
  expect(ledger.pregates['50005']?.state).toBe('queued');
  expect(ledger.pregates['50005']?.clockGoal?.head).toBe(head);
});

test('a moved PR head returns to ordinary pregate without declaring the goal green', () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`, 'b'.repeat(40));
  expect(ledger.goals.G?.status).toBe('card');
  expect(ledger.goals.G?.clockHead).toBeUndefined();
  expect(ledger.pregates['50005']?.state).toBe('queued');
});

test('a green batch pregate alone never readies a clock-stopped PR', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  ledger.pregates['50005']!.state = 'pass';
  ledger.pregates['50005']!.head = head;
  const dir = mkdtempSync(join(tmpdir(), 'clock-pass-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    let ready = 0;
    const ports = { hosts: () => ['h'], pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
      prReady: () => { ready++; return true; }, boardList: () => [], boardSet: () => true } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePass(d);
    expect(ready).toBe(0);
    expect(readLedger(d).goals.G?.status).toBe('outer-check');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('mission resume refuses a PR that moved from the saved commit', () => {
  const script = fleetMissionCheckoutScript(loadFleetConductorPolicy(), 50005, undefined, undefined, head);
  expect(script).toContain('fetch -q origin pull/50005/head');
  expect(script).toContain(`test "$repair_head" = '${head}' || { fleet_unlock; exit 1; }`);
  expect(script.indexOf('test "$repair_head"')).toBeLessThan(script.indexOf('git worktree add'));
  expect(() => fleetMissionCheckoutScript(loadFleetConductorPolicy(), 50005, undefined, undefined, 'not-a-head')).toThrow();
});

test('stage timings keep repeated visits and leave an interrupted node open', () => {
  const root = mkdtempSync(join(tmpdir(), 'clock-stages-'));
  try {
    const dir = join(root, 'graph-runs', 'si-pipeline'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'si-run.json'), JSON.stringify({ nodes: [
      { nodeId: 'implement', executed: true, startedAt: '2026-12-24T00:00:00Z', endedAt: '2026-12-24T00:02:00Z' },
      { nodeId: 'implement', executed: true, startedAt: '2026-12-24T00:03:00Z', endedAt: '2026-12-24T00:04:00Z' },
      { nodeId: 'unused', executed: true, startedAt: '2026-12-24T00:04:00Z', endedAt: '2026-12-24T00:05:00Z' },
    ], currentNode: { nodeId: 'review', startedAt: '2026-12-24T00:05:00Z' } }));
    expect(readCapsuleStageTimings(root, 'si-pipeline', 'si-run')).toEqual([
      { node: 'implement', startedAt: '2026-12-24T00:00:00Z', endedAt: '2026-12-24T00:02:00Z', minutes: 2 },
      { node: 'implement', startedAt: '2026-12-24T00:03:00Z', endedAt: '2026-12-24T00:04:00Z', minutes: 1 },
      { node: 'review', startedAt: '2026-12-24T00:05:00Z', endedAt: null, minutes: null },
    ]);
    expect(readCapsuleStageTimings(root, '../unsafe', 'si-run')).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('goal check requires explicit tests and every supported proof scene', () => {
  const contract = { contract: 'goal-contract@1' as const, core: [{ id: 'C1', claim: 'works', security4: 'none' as const,
    proof: { kind: 'sim' as const, ref: 'supervisors/GOAL-X', status: 'new' as const } }], edges: [],
    universe: [{ id: 'U1', universe: 'test' as const, event: 'runs', proof: { kind: 'synthetic' as const, ref: 'eln sim run supervisors/GOAL-X', status: 'new' as const } }] };
  expect(clockCheckPlan({ done: 'bun test src/a.test.ts', contract })).toEqual({ tests: ['src/a.test.ts'], scenes: ['supervisors/GOAL-X'] });
  expect(clockCheckPlan({ done: 'test passes', contract })).toEqual({ tests: [], scenes: ['supervisors/GOAL-X'] });
  expect(clockCheckPlan({ done: 'bun test src/a.test.ts' })).toEqual({ tests: ['src/a.test.ts'], scenes: [] });
  expect(clockCheckPlan({ done: 'test passes' })).toBeNull();
  expect(clockCheckPlan({ done: 'bun test src/a.test.ts scripts/b.test.ts', contract })).toBeNull();
  expect(clockCheckPlan({ done: 'bun test src/a.test.ts', contract: { ...contract, core: [...contract.core, { id: 'C2', claim: 'all', security4: 'none', proof: { kind: 'test', ref: 'bun run custom', status: 'new' } }] } })).toBeNull();
  expect(clockCheckPlan({ done: 'bun test src/a.test.ts', contract: { ...contract, universe: [{ ...contract.universe[0]!, proof: { ...contract.universe[0]!.proof, ref: 'eln sim run supervisors/GOAL-X --other' } }] } })).toBeNull();
});

test('only same-head green goal checks allow completion; red resumes the saved head', async () => {
  for (const green of [false, true]) {
    const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
    const g = ledger.goals.G!;
    g.files = ['src/a.test.ts'];
    g.contract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'works', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GOAL-X', status: 'new' } }], edges: [] };
    const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
    const dir = mkdtempSync(join(tmpdir(), 'clock-goal-pass-'));
    try {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
      let ready = 0, started = 0;
      const ports = { hosts: () => ['h'], pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }), boardList: () => [], boardSet: () => true,
        prReady: () => { ready++; return true; }, clockCheckStart: () => { started++; return { ok: true, detail: 'started' }; },
        clockCheckPoll: () => ({ head, tests: green, scene: green }) } as unknown as ConductorPorts;
      const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      await nodePass(d); await nodePass(d);
      const result = readLedger(d).goals.G!;
      expect(started).toBe(1);
      expect(result.status).toBe(green ? 'done' : 'verified');
      expect(ready).toBe(green ? 1 : 0);
      if (!green) { expect(result.clockResume).toBe(true); expect(result.clockHead?.head).toBe(head); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a changed goal starts a new check before accepting a green result', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  ledger.goals.G!.files = ['src/a.test.ts'];
  ledger.goals.G!.contract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'works', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GOAL-X', status: 'new' } }], edges: [] };
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
  const dir = mkdtempSync(join(tmpdir(), 'clock-changed-goal-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const keys: string[] = []; let polls = 0, ready = 0;
    const ports = { hosts: () => ['h'], pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }), boardList: () => [], boardSet: () => true,
      prReady: () => { ready++; return true; },
      clockCheckStart: (input: { planKey: string }) => { keys.push(input.planKey); return { ok: true, detail: 'started' }; },
      clockCheckPoll: () => { polls++; return { head, tests: true, scene: true }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePass(d);
    const changed = readLedger(d); changed.goals.G!.done = 'updated requirement';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(changed));
    await nodePass(d);
    expect(keys).toHaveLength(2); expect(keys[0]).not.toBe(keys[1]);
    expect(polls).toBe(1); expect(ready).toBe(0);
    await nodePass(d);
    expect(polls).toBe(2); expect(ready).toBe(1); expect(readLedger(d).goals.G?.status).toBe('done');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('harvest keeps stage timings in the body runs view', () => {
  const { parseBatchOut } = require('../kit/fleet-conductor/index.js') as typeof import('../kit/fleet-conductor/index.js');
  const { harvestOutcomes } = require('../kit/fleet-conductor/harvest-outcomes.js') as typeof import('../kit/fleet-conductor/harvest-outcomes.js');
  const { bodyRuns } = require('../kit/fleet-conductor/body-record.js') as typeof import('../kit/fleet-conductor/body-record.js');
  const stageTimings = [{ node: 'implement', startedAt: '2026-12-24T00:00:00Z', endedAt: '2026-12-24T00:02:00Z', minutes: 2 }];
  const envelope = parseBatchOut(JSON.stringify({ envelopes: [{ id: 'G', state: 'continue', summary: `CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`, graphRunId: 'si-run', stageTimings }] }))!.envelopes;
  const batch = { id: 'b', host: 'h', goals: ['G'], at: '2026-12-24T00:00:00Z', finishedAt: '2026-12-24T00:03:00Z', state: 'harvested' as const, account: null, executionPath: 'capsule' as const };
  const outcomes = harvestOutcomes(batch, {}, envelope, loadFleetConductorPolicy(), new Date(batch.finishedAt));
  const runs = bodyRuns([{ ...batch, outcomes }], '2026-12-23', { kindOf: () => 'implement', brainOf: () => null, merged: () => null, files: () => null });
  expect(runs[0]?.result).toBe('continue');
  expect(runs[0]?.graphRunId).toBe('si-run');
  expect(runs[0]?.stageTimings).toEqual(stageTimings);
});

test('goal check for another head never marks the goal done', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  ledger.goals.G!.files = ['src/a.test.ts'];
  ledger.goals.G!.contract = { contract: 'goal-contract@1', core: [{ id: 'C1', claim: 'works', security4: 'none', proof: { kind: 'sim', ref: 'supervisors/GOAL-X', status: 'new' } }], edges: [] };
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
  const dir = mkdtempSync(join(tmpdir(), 'clock-other-head-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    let ready = 0;
    const ports = { hosts: () => ['h'], pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
      prReady: () => { ready++; return true; }, boardList: () => [], boardSet: () => true,
      clockCheckStart: () => ({ ok: true, detail: 'started' }),
      clockCheckPoll: () => ({ head: 'b'.repeat(40), tests: true, scene: true }) } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePass(d); await nodePass(d);
    expect(ready).toBe(0); expect(readLedger(d).goals.G?.status).toBe('outer-check');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('an interrupted graph ID is recovered only from a unique matching process', () => {
  const root = mkdtempSync(join(tmpdir(), 'clock-pid-'));
  try {
    const dir = join(root, 'graph-runs', 'si-pipeline'); mkdirSync(dir, { recursive: true });
    const record = (id: string, pid: number) => writeFileSync(join(dir, `${id}.json`), JSON.stringify({ graphId: 'si-pipeline', runId: id, pid }));
    record('si-one', 42);
    expect(findGraphWalkByPid(root, 'si-pipeline', 42, 0)).toBe('si-one');
    record('si-two', 42);
    expect(findGraphWalkByPid(root, 'si-pipeline', 42, 0)).toBeNull();
    expect(findGraphWalkByPid(root, 'si-pipeline', 99, 0)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a spot capsule transfers its pinned head to a draft and stays open for checks', () => {
  const { takeShipTicketsFromLedger, buildShipInput, writeShipResultToLedger } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
  const dir = mkdtempSync(join(tmpdir(), 'clock-spot-'));
  try {
    const now = new Date('2026-12-24T06:00:00Z');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: {
      id: 'G', title: 'G', version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'test passes',
      // 출처: #45243 · registerManualShipBatch starts a freshly registered goal with zero attempts.
      route: 'goal', why: '', status: 'placed', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'b', host: 'h',
    } }, batches: { b: { id: 'b', host: 'h', goals: ['G'], at: now.toISOString(), state: 'placed', account: null, ship: true } }, pregates: {} }));
    const ports = { hosts: () => ['h'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'continue', summary: `CHILD_CLOCK_LOCAL goal=G head=${head} branch=capsule/x` }] }),
      prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }), shipToHq: () => ({ ok: true, pr: 50005, head }),
    } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d);
    const ledger = readLedger(d); expect(ledger.goals.G?.status).toBe('outer-check');
    const jobs = takeShipTicketsFromLedger(d, ledger); expect(jobs).toHaveLength(1);
    const built = buildShipInput(d, jobs[0]!); expect(built.ok).toBe(true);
    if (!built.ok) throw new Error(built.detail);
    expect(built.input).toMatchObject({ expectedHead: head, draft: true, branch: 'capsule/x' });
    const queued: number[] = [];
    writeShipResultToLedger(d, ledger, jobs[0]!, { ok: true, pr: 50005, head }, queued);
    expect(ledger.goals.G?.status).toBe('outer-check');
    expect(ledger.goals.G?.clockHead?.head).toBe(head);
    expect(queued).toEqual([50005]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the pinned continuation survives other verdict text in the capsule reply', () => {
  const { childHarnessIncompleteSummary } = require('./fleet-child-harness.js') as typeof import('./fleet-child-harness.js');
  const marker = `CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`;
  const summary = childHarnessIncompleteSummary({ state: 'blocked', reason: 'stopped: goal timeout', turns: 1, sessionId: null,
    reply: `verdict=needs-decompose\n${marker}` });
  expect(summary).toContain(marker);
});


test('unmeasured goal checks are recorded before ordinary ready without green evidence', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
  const dir = mkdtempSync(join(tmpdir(), 'clock-unmeasured-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const notes: string[] = []; let ready = 0, board = 0;
    const ports = { hosts: () => ['h'], pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
      prComment: (_pr: number, text: string) => { notes.push(text); return true; },
      prReady: () => { ready++; return true; }, boardList: () => { board++; return []; }, boardSet: () => true } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePass(d);
    const result = readLedger(d);
    expect(result.goals.G?.status).toBe('card'); expect(result.goals.G?.why).toContain('not measured');
    expect(notes[0]).toContain('could not be measured'); expect(ready).toBe(1); expect(board).toBe(0);
    expect(result.pregates['50005']?.state).toBe('handled');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('repeated goal check start failures spend the existing retry budget', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  ledger.goals.G!.files = ['src/a.test.ts'];
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
  const dir = mkdtempSync(join(tmpdir(), 'clock-start-spent-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const ports = { hosts: () => ['h'], pregateFacts: () => ({ cpus: 16, load1: 1, ramFreeMb: 64000 }), prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
      clockCheckStart: () => ({ ok: false, detail: 'host unavailable' }) } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    for (let i = 0; i < d.policy.placement.retryMax; i++) await nodePass(d);
    const result = readLedger(d);
    expect(['card', 'failed']).toContain(result.goals.G?.status);
    expect(result.goals.G?.why).toContain('host unavailable');
    expect(result.pregates['50005']?.state).toBe('error');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('a continuation with no native door reaches repair at the policy timeout', () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`, head, true);
  const dir = mkdtempSync(join(tmpdir(), 'clock-no-door-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const now = new Date('2026-12-24T06:00:00Z');
    const ports = { hosts: () => [] } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    nodePlace(d);
    nodePlace({ ...d, now: new Date(+now + (d.policy.pregate.timeoutSec + 1) * 1000) });
    const result = readLedger(d).goals.G!;
    expect(['card', 'failed']).toContain(result.status);
    expect(result.why).toContain('native mission door unavailable');
    expect(result.clockResume).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('goal checks wait for the same capacity reserved by regular pregates', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  ledger.goals.G!.files = ['src/a.test.ts'];
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
  ledger.pregates['50006'] = { pr: 50006, cell: null, world: null, version: null, state: 'running', host: 'h', tried: [], requeues: 0, at: '2026-12-24T06:00:00Z' };
  const dir = mkdtempSync(join(tmpdir(), 'clock-room-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    let starts = 0;
    const ports = { hosts: () => ['h'], pregateFacts: () => null,
      prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
      clockCheckStart: () => { starts++; return { ok: true, detail: 'started' }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePass(d);
    expect(starts).toBe(0); expect(readLedger(d).goals.G?.status).toBe('outer-check');
    const free = readLedger(d); free.pregates['50006']!.state = 'handled'; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(free));
    await nodePass(d); expect(starts).toBe(1);
    expect(readLedger(d).pregates['50005']?.clockReservation?.host).toBe('h');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unreadable PR ends after the existing pregate timeout', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head;
  const dir = mkdtempSync(join(tmpdir(), 'clock-unread-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const now = new Date('2026-12-24T06:00:00Z');
    const ports = { hosts: () => [], prView: () => null } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePass(d);
    expect(readLedger(d).goals.G?.status).toBe('outer-check');
    await nodePass({ ...d, now: new Date(+now + (d.policy.pregate.timeoutSec + 1) * 1000) });
    const result = readLedger(d);
    expect(result.goals.G?.status).toBe('card'); expect(result.goals.G?.why).toContain('unreadable');
    expect(result.pregates['50005']?.state).toBe('error');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('repeated infrastructure results stop at the policy limit', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  ledger.goals.G!.files = ['src/a.test.ts'];
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
  const dir = mkdtempSync(join(tmpdir(), 'clock-infra-spent-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const ports = { hosts: () => ['h'], pregateFacts: () => null,
      prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
      clockCheckStart: () => ({ ok: true, detail: 'started' }),
      clockCheckPoll: () => ({ head, tests: false, scene: false, infra: true }) } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    for (let i = 0; i < d.policy.placement.retryMax; i++) { await nodePass(d); await nodePass(d); }
    const result = readLedger(d);
    expect(['card', 'failed']).toContain(result.goals.G?.status);
    expect(result.goals.G?.why).toContain('infrastructure retries spent');
    expect(result.pregates['50005']?.state).toBe('error');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('regular pregates also wait while a goal check owns the server slot', async () => {
  const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
  ledger.goals.G!.files = ['src/a.test.ts'];
  const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
  ledger.pregates['50006'] = { pr: 50006, cell: null, world: null, version: null, state: 'queued', tried: [], requeues: 0, at: '2026-12-24T06:00:00Z' };
  const dir = mkdtempSync(join(tmpdir(), 'clock-room-reverse-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    let gateStarts = 0;
    const ports = { hosts: () => ['h'], pregateFacts: () => null, prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
      clockCheckStart: () => ({ ok: true, detail: 'started' }), clockCheckPoll: () => ({ head, tests: true, scene: true }),
      prReady: () => true, pregateStart: () => { gateStarts++; return { ok: true, detail: 'started' }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePass(d); nodePregate(d);
    expect(gateStarts).toBe(0); expect(readLedger(d).pregates['50006']?.state).toBe('queued');
    await nodePass(d); nodePregate(d);
    expect(gateStarts).toBe(1); expect(readLedger(d).pregates['50006']?.state).toBe('running');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});


test('1: repeated spot transfer failure ends with its saved location; HQ faults do not count', async () => {
  const { takeShipTicketsFromLedger, sendShipHere, writeShipResultToLedger } = await import('../kit/fleet-conductor/graph-nodes.js');
  for (const initialAttempts of [0, loadFleetConductorPolicy().placement.retryMax - 1]) {
    const dir = mkdtempSync(join(tmpdir(), 'clock-transfer-limit-'));
    try {
      const now = new Date('2026-12-24T06:00:00Z'); let calls = 0; let hq = true;
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: { id: 'G', title: 'G', version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'finish', route: 'goal', why: '', status: 'placed', attempts: initialAttempts, at: now.toISOString(), triedHosts: [], batch: 'b', host: 'spot' } }, batches: { b: { id: 'b', host: 'spot', goals: ['G'], at: now.toISOString(), state: 'placed', account: null, ship: true } }, pregates: {} }));
      const ports = { hosts: () => ['spot'], preemptible: () => true, mail: () => true,
        readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'continue', summary: `CHILD_CLOCK_LOCAL goal=G head=${head} branch=capsule/x` }] }),
        shipToHq: () => { calls++; return { ok: false, detail: hq ? 'gh pr list: HTTP 429' : 'spot disappeared' }; } } as unknown as ConductorPorts;
      const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
      nodeHarvest(d); const l = readLedger(d);
      const send = async () => { const job = takeShipTicketsFromLedger(d, l)[0]!; const result = await sendShipHere(d, job); writeShipResultToLedger(d, l, job, result, []); };
      await send(); expect(l.goals.G?.ship?.tries).toBe(0); hq = false;
      for (let i = 0; i < d.policy.ship.retryMax; i++) await send();
      const g = l.goals.G!;
      expect(calls).toBe(d.policy.ship.retryMax + 1); expect(g.status).toBe(initialAttempts ? 'card' : 'verified');
      expect(g.attempts).toBe(initialAttempts + 1); expect(g.ship).toBeUndefined(); expect(g.clockLocal).toBeUndefined();
      expect(g.why).toContain(`spot:capsule/x commit ${head}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('2: an existing red pregate is requeued and a stalled outer check times out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clock-old-red-'));
  try {
    const now = new Date('2026-12-24T06:00:00Z');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: { id: 'G', title: 'G', version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'finish', route: 'goal', why: '', status: 'placed', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'b', host: 'h' } }, batches: { b: { id: 'b', host: 'h', goals: ['G'], at: now.toISOString(), state: 'placed', account: null } }, pregates: { '50005': { pr: 50005, cell: 'OLD', world: 'supervisors', version: 'sim', state: 'red', tried: ['h'], requeues: 3, at: now.toISOString(), head: 'b'.repeat(40) } } }));
    const ports = { hosts: () => ['h'], preemptible: () => false,
      prView: () => ({ state: 'OPEN', isDraft: true, head, branch: 'capsule/x' }),
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'continue', summary: `CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x` }] }) } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d); const l = readLedger(d);
    expect(l.pregates['50005']?.state).toBe('queued'); expect(l.pregates['50005']?.clockGoal?.head).toBe(head);
    expect(l.goals.G?.clockOuterSince).toBe(now.toISOString());
    const limitMs = d.policy.pregate.timeoutSec * d.policy.placement.retryMax * 1000;
    l.pregates['50005']!.state = 'running'; writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
    const later = new Date(+now + limitMs + 1000);
    nodeHarvest({ ...d, now: later });
    const running = readLedger(d); expect(running.goals.G?.status).toBe('outer-check');
    running.pregates['50005']!.state = 'queued'; running.goals.G!.clockOuterProgressAt = later.toISOString();
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(running));
    nodeHarvest({ ...d, now: new Date(+later + 1000) }); expect(readLedger(d).goals.G?.status).toBe('outer-check');
    nodeHarvest({ ...d, now: new Date(+later + limitMs + 1000) });
    const after = readLedger(d); expect(['card', 'failed']).toContain(after.goals.G?.status);
    expect(after.goals.G?.why).toContain('outer check timed out'); expect(after.pregates['50005']?.state).toBe('error');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('3: an idle place tick adds no clock-only ledger write', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clock-no-save-'));
  try {
    const file = join(dir, 'ledger.json'); writeFileSync(file, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    const rename = spyOn(fs, 'renameSync');
    const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports: { hosts: () => [] } as unknown as ConductorPorts };
    try {
      nodePlace(d); expect(rename.mock.calls.filter(call => call[1] === file)).toHaveLength(1);
      nodePlace(d); expect(rename.mock.calls.filter(call => call[1] === file)).toHaveLength(1);
    } finally { rename.mockRestore(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('4: nodePass reads goal-text contract and refuses malformed contract evidence', async () => {
  for (const malformed of [false, true]) {
    const ledger = harvest(`goal timeout · CHILD_CLOCK_CONTINUE pr=50005 head=${head} branch=capsule/x`);
    const g = ledger.goals.G!;
    const contract = { contract: 'goal-contract@1' as const, core: [{ id: 'C1', claim: 'scene', security4: 'none' as const, proof: { kind: 'sim' as const, ref: 'supervisors/GOAL-X', status: 'new' as const } }], edges: [] };
    g.goal = malformed ? 'bun test src/a.test.ts\n## CONTRACT\n```yaml\n[\n```' : contractDocumentBlock(contract);
    const row = ledger.pregates['50005']!; row.state = 'pass'; row.head = head; row.host = 'h';
    const dir = mkdtempSync(join(tmpdir(), 'clock-text-contract-'));
    try {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger)); let scene = '', comments = 0;
      const ports = { hosts: () => ['h'], pregateFacts: () => null, prView: () => ({ state: 'OPEN', head, branch: 'capsule/x', isDraft: true }),
        clockCheckStart: (input: { plan: { scenes: string[] } }) => { scene = input.plan.scenes.join(); return { ok: true, detail: 'started' }; },
        clockCheckPoll: () => ({ head, tests: true, scene: true }), prComment: () => { comments++; return true; }, prReady: () => true } as unknown as ConductorPorts;
      const d = { dir, now: new Date('2026-12-24T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
      await nodePass(d); await nodePass(d);
      expect(scene).toBe(malformed ? '' : 'supervisors/GOAL-X');
      expect(readLedger(d).goals.G?.status).toBe(malformed ? 'card' : 'done');
      expect(comments).toBe(malformed ? 1 : 0);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('5: nodeHarvest records continue without a saved commit as a failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clock-no-marker-'));
  try {
    const now = new Date('2026-12-24T06:00:00Z');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { G: { id: 'G', title: 'G', version: 'sim', kind: 'implement', world: 'supervisors', priority: 'P1', done: 'finish', route: 'goal', why: '', status: 'placed', attempts: 0, at: now.toISOString(), triedHosts: [], batch: 'b', host: 'h' } }, batches: { b: { id: 'b', host: 'h', goals: ['G'], at: now.toISOString(), state: 'placed', account: null } }, pregates: {} }));
    const ports = { hosts: () => ['h'], preemptible: () => false, readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G', state: 'continue', summary: 'no saved commit' }] }) } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    nodeHarvest(d); expect(readLedger(d).batches.b?.outcomes?.[0]?.class).toBe('agent-fail');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

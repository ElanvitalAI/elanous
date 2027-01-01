import { expect, test } from 'bun:test';
import { bodyRuns, bodyTable, runsOfInstall, type BodyRecordFacts, type RecordedBatch } from './body-record.js';
import type { GoalOutcome } from './execution-yield.js';
import { harvestOutcomes } from './harvest-outcomes.js';
import { loadFleetConductorPolicy, readCheckpointState, type BatchRow } from './graph-nodes.js';
import { kindOf, parseBatchOut } from './index.js';
import { renderBodyTable } from './body-record-live.js';
import { world } from '../../ux-sim/sim-world/fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { workerPublication } from '../../ux-sim/sim-world/supervisors/case-repair-c792e6e4-5036-1-rest-remaining.js';
import { run as runCuts } from '../../ux-sim/sim-world/fleet/GOAL-CUT-BODY-GOES-ON-PROOF.js';
import { failures } from '../failure-inbox/index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('repeated saved cuts report each end reason with its category and checkpoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-reasons-'));
  try {
    const result = await runCuts(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min', 'agent exited with code 1: max turns']);
    const report = failures(root).find(r => r.ref === 'CUT-CELL');
    expect(result.goal.cuts).toHaveLength(3);
    expect(report).toBeDefined();
    const parts = report!.line.split(' · ');
    expect(parts).toEqual([
      `CUT-CELL cut 3 times, needs a repair: turn or time limit: agent exited with code 1: max turns (agy on worker-a, saved ${result.goal.cuts![0]!.head.slice(0, 12)})`,
      // 출처: .rules/30-harness/testing-gates.md R-TST37 — synthetic termination message above, not a configured limit.
      `turn or time limit: stopped: goal timeout: wallclock-cap: 90 min (claude on worker-a, saved ${result.goal.cuts![1]!.head.slice(0, 12)})`,
      `turn or time limit: agent exited with code 1: max turns (zai on worker-a, saved ${result.goal.cuts![2]!.head.slice(0, 12)})`,
      expect.stringMatching(/^last work /),
    ]);
    expect(result.placed).toEqual([2, 3, 3]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('repair report keeps the canonical cut category in the ledger while rendering turn limits together', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-report-label-'));
  try {
    const result = await runCuts(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min', 'agent exited with code 1: max turns']);
    const report = failures(root).find(r => r.ref === 'CUT-CELL');
    expect(result.goal.cuts?.map(c => c.cut)).toEqual(['max turns', 'goal timeout', 'max turns']);
    expect(report?.line).toContain('turn or time limit: agent exited with code 1: max turns');
    expect(report?.line).toContain('turn or time limit: stopped: goal timeout: wallclock-cap: 90 min');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('saved cut replay keeps concrete checkpoint rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-checkpoint-rows-'));
  try {
    const result = await runCuts(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: 90 min', 'agent exited with code 1: max turns']);
    const cuts = result.goal.cuts!;
    expect(cuts).toHaveLength(3);
    expect(cuts.every(cut => typeof cut.head === 'string' && cut.head.length === 40)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('repeated saved cuts report each specific end with its category and checkpoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-report-'));
  try {
    const result = await runCuts(root, ['agent exited with code 1: max turns', 'stopped: goal timeout: wallclock-cap: elapsed', 'agent exited with code 1: max turns']);
    const report = failures(root).find(row => row.ref === 'CUT-CELL')?.line ?? '';
    expect(result.repairs).toBe(1);
    expect(report).toMatch(/turn or time limit \([^)]*saved [0-9a-f]{12}, reason: agent exited with code 1: max turns\)/);
    expect(report).toMatch(/turn or time limit \([^)]*saved [0-9a-f]{12}, reason: stopped: goal timeout: wallclock-cap: elapsed\)/);
    const entries = report.split('cut 3 times, needs a repair: ')[1]?.split(' · last work ')[0]?.split(' · ') ?? [];
    expect(entries.map(entry => entry.match(/^(turn or time limit) \([^)]* on [^,]+, saved ([0-9a-f]{12}), reason: ([^)]+)\)$/)?.slice(1))).toEqual([
      ['turn or time limit', result.goal.cuts![0]!.head.slice(0, 12), 'agent exited with code 1: max turns'],
      ['turn or time limit', result.goal.cuts![1]!.head.slice(0, 12), 'stopped: goal timeout: wallclock-cap: elapsed'],
      ['turn or time limit', result.goal.cuts![2]!.head.slice(0, 12), 'agent exited with code 1: max turns'],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('saved cut retains the full failure reason for the repair report', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-long-reason-'));
  try {
    const reason = `agent exited with code 1: max turns ${'detail '.repeat(30)}END-OF-REASON`;
    const result = await runCuts(root, [reason, reason, reason]);
    expect(result.goal.cuts?.[0]?.reason).toBe('agent exited with code 1: max turns detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail detail END-OF-REASON');
    expect(failures(root).find(row => row.ref === 'CUT-CELL')?.line).toContain('END-OF-REASON');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('saved cut report puts an unconfigured timeout reason after its checkpoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-unconfigured-reason-'));
  try {
    const result = await runCuts(root, ['stopped: goal timeout: wallclock-cap: unavailable', 'stopped: goal timeout: wallclock-cap: unavailable', 'stopped: goal timeout: wallclock-cap: unavailable']);
    const report = failures(root).find(row => row.ref === 'CUT-CELL')?.line ?? '';
    expect(report).toContain(`saved ${result.goal.cuts![0]!.head.slice(0, 12)}, reason: stopped: goal timeout: wallclock-cap: unavailable`);
    expect(report).not.toContain('turn or time limit: stopped: goal timeout: wallclock-cap: unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('bounded saved machine reasons redact credentials and omit the last answer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-bounded-safe-'));
  try {
    const secret = 'sk-proj-' + 'a'.repeat(40);
    const end = `agent exited with code 1: max turns ${'detail '.repeat(25)}${secret}\u001b[31m\n[last-answer] PRIVATE-ANSWER`;
    const result = await runCuts(root, [end, end, end]);
    const saved = JSON.stringify(result.goal.cuts);
    const report = failures(root).find(row => row.ref === 'CUT-CELL')?.line ?? '';
    expect(saved).toContain('detail detail');
    expect(saved).not.toContain(secret);
    expect(report).not.toContain(secret);
    expect(saved).not.toContain('PRIVATE-ANSWER');
    expect(report).not.toContain('PRIVATE-ANSWER');
    expect(saved).not.toContain('\\u001b');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('saved machine reasons normalize terminal controls before the real repair report keeps them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-control-normalize-'));
  try {
    const end = `agent exited with code 1: max turns ${'detail '.repeat(18)}\u001b[31m\n[last-answer] PRIVATE-ANSWER`;
    const result = await runCuts(root, [end, end, end]);
    const saved = result.goal.cuts?.[0]?.reason ?? '';
    const report = failures(root).find(row => row.ref === 'CUT-CELL')?.line ?? '';
    expect(saved).toContain('agent exited with code 1: max turns');
    expect(saved).toContain('detail detail');
    expect(saved).not.toContain('PRIVATE-ANSWER');
    expect(saved).not.toContain('\u001b');
    expect(saved).not.toContain('\\n');
    expect(report).toContain(saved);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('a large checked blocker does not enter the saved-cut repair path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cut-large-blocker-'));
  try {
    const end = `incomplete blocked · blocked on decision: ${'detail '.repeat(150_000)}`;
    const result = await runCuts(root, [end, end, end]);
    expect(result.goal.cuts).toBeUndefined();
    expect(result.goal.status).toBe('carded');
    expect(result.repairs).toBe(0);
    expect(result.placed).toEqual([1]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

const policy = loadFleetConductorPolicy();
const o = (goal: string, cls: string, extra: Partial<GoalOutcome> = {}) => ({ goal, class: cls, reason: cls, wallMin: 10, peakRssMb: null, body: 'child-harness', ...extra }) as GoalOutcome;
const b = (id: string, min: number, x: Partial<RecordedBatch>): RecordedBatch => ({ id, host: 'pad', at: `2026-12-22T01:${String(min).padStart(2, '0')}:00.000Z`, finishedAt: `2026-12-22T02:${String(min).padStart(2, '0')}:00.000Z`, state: 'harvested', executionPath: 'mission', ...x });
const facts: BodyRecordFacts = { kindOf: g => kindOf(g, policy), brainOf: ran => ({ agy: { payer: 'agy', model: null }, codex: { payer: 'codex', model: null }, 'glm-5.3': { payer: 'zai', model: 'glm-5.3' } })[ran] ?? null,
  merged: pr => pr < 100, files: pr => pr === 2 ? ['src/ux-sim/x.ts', 'src/a.test.ts'] : ['src/a.ts'] };
const agy = { payer: 'agy', model: 'gemini-m' };
const SINCE = '2026-12-22T00:00:00.000Z';

test('both worker kinds execute publication and report the recovery branch', () => {
  for (const kind of ['implement', 'sim-scene'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'worker-publication-'));
    try {
      const seen = workerPublication(root, kind);
      expect(seen.status).toBe(0);
      expect(seen.retryStatus).toBe(0);
      expect(seen.retryBranch).toBe(seen.published);
      expect(seen.published).toStartWith(`fleet/${kind}-cell-`);
      expect(seen.original).toBe(seen.other);
      expect(seen.target).toBe(seen.head);
      expect(seen.hasResultBranch).toBe(true);
      expect(seen.hasPrBranch).toBe(true);
      expect(seen.hqSafe).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('worker publication refuses unrelated push failure without a branch', () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-reject-'));
  try {
    const seen = workerPublication(root, 'implement', true);
    expect(seen.status).not.toBe(0);
    expect(seen.published).toBe('');
    expect(seen.original).toBe(seen.other);
    expect(seen.stderr).toContain('push failed:');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('conductor waits without servers and carries the reserved chunk after an hour', async () => {
  const root = mkdtempSync(join(tmpdir(), 'conductor-outage-'));
  try {
    const a = world(root, 'outage', i => i < 2 ? { settled: 'taken', head: (100 + i).toString(16).padStart(40, '0') } : null);
    a.w.hosts = [];
    await a.loop();
    expect(a.w.begun).toEqual([]);
    const reserved = a.rows().map(r => r.batch);
    expect(reserved).toHaveLength(1);
    const resumed = world(root, 'outage', i => i < 2 ? { settled: 'taken', head: (100 + i).toString(16).padStart(40, '0') } : null, { resume: true });
    resumed.w.now = a.w.now + 60 * 60_000;
    expect(resumed.rows().map(r => r.batch)).toEqual(reserved);
    const done = await resumed.whole();
    expect(done.over).toMatchObject({ pieces: 2, results: 2 });
    expect(resumed.w.begun).toHaveLength(1);
    expect(resumed.w.told).toBe('CELL-0\t끝남\t0000000000000000000000000000000000000064\nCELL-1\t끝남\t0000000000000000000000000000000000000065\n');
    expect(Object.keys(readCheckpointState(resumed.d()).goals)).toEqual(['CELL-0', 'CELL-1']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('a run that never got to work, or was turned away by our own check, is not a failure of its body', () => {
  const [row] = bodyTable(bodyRuns([b('one', 1, { brain: agy, brainRan: 'agy', produced: { A: 'pr:1' },
    outcomes: [o('A', 'pr'), o('B', 'worktree'), o('C', 'preflight'), o('D', 'environment'), o('E', 'agent-fail', { failureClass: 'child-needs-decompose' }), o('F', 'lost')] })], SINCE, facts));
  expect(row).toMatchObject({ body: 'mission', payer: 'agy', model: 'gemini-m', prs: 1, landed: 1, unproven: 0, causes: { 'child-needs-decompose': 1 } });
  expect(row!.results).toEqual({ done: 1, continue: 0, failed: 1, nothing: 0, empty: 0, environment: 3, returned: 0, lost: 1 });
});

test('the brain is the one the receipt names · else the asked one, marked unproven · else not recorded', () => {
  const runs = bodyRuns([
    b('moved', 1, { brain: agy, brainRan: 'codex', outcomes: [o('A', 'agent-fail')] }),
    b('capsule', 2, { executionPath: 'capsule', brain: { payer: 'agy' }, outcomes: [o('B', 'agent-fail', { brainRan: 'glm-5.3' })] }),
    b('relay', 3, { brain: agy, brainRan: 'acp-hq-relay', outcomes: [o('C', 'agent-fail')] }),
    b('silent', 4, { brain: agy, outcomes: [o('D', 'agent-fail')] }),
    b('old', 5, { outcomes: [o('E', 'agent-fail')] })], SINCE, facts);
  expect(runs.map(r => r.brain && `${r.brain.payer} ${r.brain.model} ${r.brain.proven}`)).toEqual(['codex null true', 'zai glm-5.3 true', 'agy gemini-m false', 'agy gemini-m false', null]);
  expect(bodyTable(runs).find(r => r.payer === 'not recorded')?.results.failed).toBe(1);
});

test('scene work is counted apart: by the cell name, and by a landed PR that changed only scenes and tests', () => {
  const runs = bodyRuns([b('x', 1, { brain: agy, brainRan: 'agy', produced: { REAL: 'pr:1', 'ONLY-SCENE': 'pr:2', OPEN: 'pr:200' },
    outcomes: [o('REAL', 'pr'), o('ONLY-SCENE', 'pr'), o('OPEN', 'pr'), o('SCENE-AUTHOR-1', 'agent-fail')] })], SINCE, facts);
  expect(runs.map(r => [r.goal, r.work, r.landed])).toEqual([['REAL', 'implement', true], ['ONLY-SCENE', 'scene', true], ['OPEN', 'implement', false], ['SCENE-AUTHOR-1', 'scene', null]]);
  expect(bodyTable(runs).map(r => [r.work, r.prs, r.landed])).toEqual([['implement', 2, 1], ['scene', 1, 1]]);
  // unread main = unknown, never «not landed»
  expect(bodyTable(bodyRuns([b('x', 1, { brain: agy, produced: { REAL: 'pr:1' }, outcomes: [o('REAL', 'pr')] })], SINCE, { ...facts, merged: () => null }))[0]!.landed).toBeNull();
});

test('a task that named nothing to work on is no failure of the brain', () => {
  const [row] = bodyTable(bodyRuns([b('x', 1, { brain: agy, outcomes: [o('EMPTY', 'agent-fail'), o('REAL', 'agent-fail'), o('EMPTY-DONE', 'pr')] })], SINCE, { ...facts, emptyTask: g => g.startsWith('EMPTY') }));
  expect(row!.results).toMatchObject({ done: 1, failed: 1, empty: 1 });
});

test('a body that ended without finishing did not find «nothing to do» · an old row that names a broken environment is one', () => {
  const [row] = bodyTable(bodyRuns([b('x', 1, { brain: agy, outcomes: [o('A', 'no-change', { reason: 'incomplete blocked · done without artifact' }), o('B', 'no-change', { reason: 'CAPSULE_NO_CHANGE B base=1' }),
    o('C', 'no-change', { reason: 'incomplete blocked · implement-abort=fake-llm' }), o('D', 'agent-fail', { reason: 'HQ ship refused: gh pr list: Error: Executable not found in $PATH: "gh"; preserved branch x', failureClass: 'hq-ship' }),
    o('E', 'agent-fail', { reason: 'Error: agent exited with code 1: brain relay stream-broken: TimeoutError: The operation timed out.' })] })], SINCE, { ...facts, environment: r => policy.environment.patterns.some(p => p.test(r)) }));
  expect(row!.results).toMatchObject({ failed: 1, nothing: 1, environment: 3 });
});

test('a run whose PR is on record is done, also when its last words were read as a refusal', () => {
  const [run] = bodyRuns([b('x', 1, { brain: agy, produced: { A: 'pr:200' }, outcomes: [o('A', 'preflight', { failureClass: 'isolation-refusal' })] })], SINCE, facts);
  expect(run).toMatchObject({ result: 'done', pr: 200 });
});

test('a retry names the batch before it, also one older than the window · refused batches are returned work', () => {
  const runs = bodyRuns([b('late', 9, { state: 'refused', outcomes: [o('A', 'agent-fail')] }), b('early', 1, { finishedAt: '2026-12-21T23:00:00.000Z', outcomes: [o('A', 'agent-fail')] })], SINCE, facts);
  expect(runs.map(r => [r.batch, r.after, r.result, r.evidence])).toEqual([['late', 'early', 'returned', `${runs[0]!.host}:fleet-work/late/`]]);
});

test('the harvest keeps the brain a capsule receipt names', () => {
  const out = parseBatchOut(JSON.stringify({ envelopes: [{ id: 'A', state: 'failed', summary: 'x', selectedBrain: { name: 'glm-5.3' } }, { id: 'B', state: 'failed', summary: 'x' }] }))!;
  const rows = harvestOutcomes({ id: 'c', host: 'pad', goals: ['A', 'B'], at: SINCE, state: 'harvested', account: null, executionPath: 'capsule' } as BatchRow, {}, out.envelopes, policy, new Date(SINCE));
  expect(rows.map(r => r.brainRan)).toEqual(['glm-5.3', undefined]);
});

test('the default table counts the installed version only · the rest is «not known yet»', () => {
  const sha = 'a3dd294deb42'; const install = { shas: [sha], at: '2026-12-22T01:30:00.000Z' };
  const runs = bodyRuns([b('before', 1, { brain: agy, brainRan: 'agy', outcomes: [o('A', 'agent-fail')] }), b('after', 40, { brain: { payer: 'codex' }, brainRan: 'codex', outcomes: [o('B', 'pr'), o('C', 'worktree')] }),
    b('other-pin', 50, { version: { sha: 'b'.repeat(40) }, brain: agy, outcomes: [o('D', 'agent-fail')] }), b('early-pin', 5, { version: { sha: `${sha}${'0'.repeat(28)}` }, brain: agy, outcomes: [o('E', 'worktree')] })], SINCE, facts);
  const latest = runsOfInstall(runs, install);
  expect(latest.map(r => r.batch)).toEqual(['early-pin', 'after', 'after']);
  const text = renderBodyTable(bodyTable(latest), 'now', bodyTable(runs));
  expect(text).toMatch(/mission +codex +implement +1 +0 /);
  expect(text).toMatch(/mission +agy gemini-m +implement +not known yet/);
  // a body seen only before the install stays in the list
  expect(renderBodyTable([], 'now', bodyTable(runs))).toMatch(/codex +implement +not known yet/);
});

test('the printed table names every column and why runs failed', () => {
  const text = renderBodyTable(bodyTable(bodyRuns([b('x', 1, { brain: agy, brainRan: 'agy', outcomes: [o('A', 'agent-fail', { failureClass: 'blocked' })] })], SINCE, facts)), SINCE);
  expect(text).toContain('why failed'); expect(text).toMatch(/mission +agy gemini-m +implement +0 +1 .*blocked 1/);
});

test('a failure the autopsy has no class for is printed by its named cause', () => {
  const [row] = bodyTable(bodyRuns([b('x', 1, { brain: agy, outcomes: [o('A', 'agent-fail', { failureClass: 'unclassified', cause: 'left-unfinished' }), o('B', 'agent-fail', { failureClass: 'unclassified', cause: 'unnamed' }),
    o('C', 'agent-fail', { failureClass: 'blocked', cause: 'needs-decision' })] })], SINCE, facts));
  expect(row!.causes).toEqual({ 'left-unfinished': 1, unclassified: 1, blocked: 1 });
});

test('goal work records preserve measured memory and name missing memory', () => {
  const batch = b('work', 1, { brain: agy, brainRan: 'agy', executionPath: 'capsule', outcomes: [o('A', 'pr', { peakRssMb: 42 }), o('B', 'lost')] });
  const runs = bodyRuns([batch], SINCE, facts);
  expect(runs.map(r => [r.goal, r.body, r.brain?.payer, r.peakRssMb])).toEqual([
    ['A', 'capsule', 'agy', 42],
    ['B', 'capsule', 'agy', 'unmeasured'],
  ]);
});

test('goal work records preserve toolCalls and firstReviewCoreCount and mark missing values unmeasured', () => {
  const batch = b('work2', 2, {
    brain: agy, brainRan: 'agy', executionPath: 'capsule', produced: { A: 'pr:101', C: 'pr:102' },
    outcomes: [o('A', 'pr', { peakRssMb: 128, toolCalls: 7 }), o('B', 'lost'), o('C', 'pr', { peakRssMb: 64, toolCalls: 0 })],
  });
  const runs = bodyRuns([batch], SINCE, { ...facts, firstReviewCoreCount: pr => pr === 101 ? 2 : pr === 102 ? 0 : null });
  expect(runs.map(r => [r.goal, r.peakRssMb, r.toolCalls, r.firstReviewCoreCount])).toEqual([
    ['A', 128, 7, 2],
    ['B', 'unmeasured', 'unmeasured', 'unmeasured'],
    ['C', 64, 0, 0],
  ]);
  const out = parseBatchOut(JSON.stringify({ envelopes: [{ id: 'A', state: 'done', summary: 'ok', toolCalls: 5, rssPeakMb: 90 }, { id: 'B', state: 'failed', summary: 'x' }] }))!;
  const harvested = harvestOutcomes({ id: 'h', host: 'pad', goals: ['A', 'B'], at: SINCE, state: 'harvested', account: null, executionPath: 'capsule' } as BatchRow, {}, out.envelopes, policy, new Date(SINCE));
  expect(harvested.map(r => [r.goal, r.peakRssMb, r.toolCalls])).toEqual([['A', 90, 5], ['B', null, undefined]]);
});

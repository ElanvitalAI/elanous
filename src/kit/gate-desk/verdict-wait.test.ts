import { expect, test } from 'bun:test';
import type { Job } from './index.js';
import { bodyEndToVerdict, lookAtVerdicts } from './verdict-wait.js';
import { withAct, type FlowRow } from '../flow-step/index.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercisePlacementHold } from '../../ux-sim/sim-world/supervisors/goal-case-repair-5b0da096-4915-1-proof.js';
import { exerciseHostWait } from '../../ux-sim/sim-world/supervisors/goal-case-repair-d8bf98df-4825-1-proof.js';
import { exerciseLaneCapHold, simWorldScenarios as laneCapScenarios } from '../../ux-sim/sim-world/supervisors/goal-case-repair-088fb0bb-6172-1-proof.js';

test('dispatch reports each host and asks for room before repair', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-wait-'));
  try {
    const { result, held } = exerciseHostWait(root);
    const step = result.steps[0];
    expect(step?.why).toContain('avoid: avoided');
    expect(step?.why).toContain('busy: cheap check running');
    expect(step?.why).toContain('full: room-0');
    expect(step).toMatchObject({ code: 'no lane room', way: 'gate-room-request' });
    expect(held?.status).toBe('queued');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('host wait proof keeps typed runner and lane evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'host-wait-typed-'));
  try {
    const { result, recheck } = exerciseHostWait(root);
    expect(result.steps[0]?.why).toContain('pregate:overloaded=3');
    expect(recheck?.steps[0]?.way).toBe('closed-hosts-recheck');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dispatch held verdict retains each host rejection when event write fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'placement-hold-'));
  try {
    const hold = exercisePlacementHold(root).holds?.[0];
    expect(hold?.code).toBe('placement rejected candidates');
    expect(hold?.why).toContain('stale-host: tag-mismatch');
    expect(hold?.why).toContain('busy-host: not-ready');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dispatch held verdict names an unavailable placement snapshot', () => {
  const root = mkdtempSync(join(tmpdir(), 'placement-unavailable-'));
  try {
    const hold = exercisePlacementHold(root, true).holds?.[0];
    expect(hold?.code).toBe('placement rejected candidates');
    expect(hold?.why).toContain('placement snapshot unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const now = new Date('2026-12-23T12:00:00Z');
const at = (min: number) => new Date(+now + min * 60_000).toISOString();
const job = (key: string, patch: Partial<Job> = {}): Job => ({ schema: 1, key, kind: 'pregate-light', by: 'test', params: {}, status: 'done', attempt: 1, submittedAt: at(-20), queuedAt: at(-20), updatedAt: at(-10), endedAt: at(-10), result: { rc: 0 }, ...patch });
const measure = (jobs: Job[] | null) => bodyEndToVerdict(jobs, now, 60 * 60_000);

test('median of first measured verdicts in the window', () => {
  expect(measure([job('a'), job('b', { submittedAt: at(-30), endedAt: at(-10), result: { rc: 1 } }), job('old', { submittedAt: at(-90), endedAt: at(-70) })])).toBe(15);
  expect(measure([job('a', { params: { head: 'x' }, endedAt: at(-15) }), job('b', { params: { head: 'x' } })])).toBe(5);
});
test('completed first verdicts take precedence over waiting ages', () => {
  const queued = job('queued', { status: 'queued', submittedAt: at(-40) });
  const first = job('first', { params: { pr: '1', head: 'x' }, submittedAt: at(-20), endedAt: at(-15) });
  const retry = job('retry', { params: { pr: '1', head: 'x' }, submittedAt: at(-20), endedAt: at(-10) });
  expect(measure([queued, first, retry])).toBe(5);
  expect(measure([queued, job('old', { submittedAt: at(-90), endedAt: at(-70) })])).toBe(40);
  expect(measure([queued, job('infra', { status: 'failed', result: { rc: 1, why: 'infra checkout' } })])).toBe(40);
});
test('unread, infra, unknown and invalid are never zero', () => {
  expect(measure(null)).toBeNull();
  expect(measure([job('infra', { status: 'failed', result: { rc: 1, why: 'infra checkout' } }), job('unknown', { result: { rc: null } }), job('bad', { endedAt: 'bad' })])).toBeNull();
});
test('179 waits get a reason and take successive ways, unread dispatch takes none', () => {
  const jobs = Array.from({ length: 179 }, (_, i) => job(String(i), { status: 'queued', submittedAt: at(-20) }));
  const dispatch = { waiting: jobs.map(j => ({ key: j.key, kind: j.kind, lane: 'pregate', why: 'no lane room' })) };
  const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
  const p = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
  const first = lookAtVerdicts(jobs, dispatch, lanes, null, p, now);
  expect(first.steps[0]).toMatchObject({ way: 'gate-room-request', count: 179, why: 'no lane room (pregate:overloaded=3)' });
  const emptyHosts = lookAtVerdicts(jobs, { waiting: jobs.map(j => ({ key: j.key, kind: j.kind, lane: 'pregate', why: 'no room hosts' })) }, lanes, null, p, now);
  expect(emptyHosts.steps[0]).toMatchObject({ code: 'no lane room', way: 'gate-room-request', count: 179, why: 'no room hosts (pregate:overloaded=3)' });
  expect(lookAtVerdicts(jobs, null, lanes, first.row, p, now).steps).toEqual([]);
  const later = new Date(+now + 30 * 60_000);
  const judged = lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, first.steps[0]!), p, later);
  expect(judged.undo).toHaveLength(1);
  const second = lookAtVerdicts(jobs, dispatch, lanes, judged.row, p, later);
  expect(second.steps[0]?.way).toBe('closed-hosts-recheck');
  const judgedAgain = lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, second.steps[0]!), p, new Date(+later + 30 * 60_000));
  expect(lookAtVerdicts(jobs, dispatch, lanes, judgedAgain.row, p, new Date(+later + 30 * 60_000)).steps[0]?.way).toBe('repair');
});
test('room-0 waits preserve evidence and take capacity steps before repair', () => {
  const jobs = ['a', 'b'].map(key => job(key, { status: 'queued' }));
  const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3, 'stale facts': 0 } }];
  const p = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
  for (const why of ['room-0', 'room-0, host-a busy (4 slots), host-b seats unread']) {
    const dispatch = { waiting: jobs.map(j => ({ key: j.key, kind: j.kind, lane: 'pregate', why })) };
    const first = lookAtVerdicts(jobs, dispatch, lanes, null, p, now);
    expect(first.steps[0]).toMatchObject({ code: 'no lane room', way: 'gate-room-request', count: 2, why: `${why} (pregate:overloaded=3)` });
    const later = new Date(+now + 30 * 60_000);
    const judged = lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, first.steps[0]!), p, later);
    const second = lookAtVerdicts(jobs, dispatch, lanes, judged.row, p, later);
    expect(second.steps[0]?.way).toBe('closed-hosts-recheck');
    const end = new Date(+later + 30 * 60_000);
    const judgedAgain = lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, second.steps[0]!), p, end);
    expect(lookAtVerdicts(jobs, dispatch, lanes, judgedAgain.row, p, end).steps[0]?.way).toBe('repair');
    expect(lookAtVerdicts(jobs, { waiting: [] }, lanes, null, p, now).row.held).toBeNull();
  }
  for (const why of ['room-01', 'room-0 unrelated']) {
    const seen = lookAtVerdicts(jobs, { waiting: jobs.map(j => ({ key: j.key, kind: j.kind, why })) }, lanes, null, p, now);
    expect(seen.steps[0]).toMatchObject({ code: why, way: 'repair' });
  }
});
test('land hold remains visible without repair or doctor alongside actionable waits', () => {
  const reason = 'land hold on #55990: its check waits in its place';
  const jobs = [job('held', { status: 'queued', params: { pr: '55990' }, submittedAt: at(-60) })];
  const dispatch = { waiting: [{ key: 'held', kind: 'pregate-light', lane: 'pregate', why: reason }] };
  const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
  const p = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
  let row: FlowRow | null = null;
  for (let i = 0; i < 4; i++) {
    const seen = lookAtVerdicts(jobs, dispatch, lanes, row, p, new Date(+now + i * 60 * 60_000));
    expect(seen.row.held).toEqual({ [reason]: 1 });
    expect(seen.steps).toEqual([]);
    row = seen.row;
  }
  const mixed = lookAtVerdicts([...jobs, job('capacity', { status: 'queued' })], { waiting: [...dispatch.waiting, { key: 'capacity', kind: 'pregate-light', lane: 'pregate', why: 'lane cap' }] }, lanes, row, p, now);
  expect(mixed.steps.map(s => s.way)).toEqual(['gate-room-request']);
  expect(lookAtVerdicts(jobs, { waiting: [] }, lanes, row, p, now).row.held).toBeNull();
  expect(lookAtVerdicts(jobs, { waiting: [{ ...dispatch.waiting[0]!, why: 'land hold on #55990: unexpected error' }] }, lanes, null, p, now).steps[0]?.way).toBe('repair');
});
test('dispatcher reason code survives held verdict synthesis', () => {
  const reason = 'placement rejected candidates: stale-host: tag-mismatch';
  const jobs = [job('coded', { status: 'queued' })];
  const dispatch = { waiting: [{ key: 'coded', kind: 'pregate-light', lane: 'pregate', why: reason, code: 'placement rejected candidates' }] };
  const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
  const p = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
  expect(lookAtVerdicts(jobs, dispatch, lanes, null, p, now).steps[0]).toMatchObject({ code: 'placement rejected candidates', why: `${reason} (pregate:overloaded=3)` });
});

test('composite room exhaustion uses stable capacity actions and retains all diagnostics', () => {
  const jobs = [job('capacity', { status: 'queued' })];
  const why = 'avoided, room-0, cheap check running, spot draining, spot-gcp-12231858-2680da7e busy (2 slots), spot-gcp-12240239-136c5c70 busy (2 slots), spot-gcp-12240339-c86b76f4 busy (2 slots)';
  const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
  const p = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 };
  const dispatch = { waiting: [{ key: 'capacity', kind: 'pregate-light', lane: 'pregate', why }] };
  const first = lookAtVerdicts(jobs, dispatch, lanes, null, p, now);
  expect(first.steps[0]).toMatchObject({ code: 'no lane room', way: 'gate-room-request', why: `${why} (pregate:overloaded=3)` });
  const changed = { waiting: [{ ...dispatch.waiting[0]!, why: 'new-host busy (2 slots), spot draining, room-0, avoided' }] };
  const later = new Date(+now + 30 * 60_000);
  const judged = lookAtVerdicts(jobs, changed, lanes, withAct(first.row, first.steps[0]!), p, later);
  expect(judged.undo).toHaveLength(1);
  expect(lookAtVerdicts(jobs, changed, lanes, judged.row, p, later).steps[0]).toMatchObject({ code: 'no lane room', way: 'closed-hosts-recheck', why: 'new-host busy (2 slots), spot draining, room-0, avoided (pregate:overloaded=3)' });
  for (const reason of ['room-0 error', 'error, room-0', 'placement rejected candidates: room-0', 'room-0, unexpected error']) {
    expect(lookAtVerdicts(jobs, { waiting: [{ key: 'capacity', kind: 'pregate-light', why: reason }] }, lanes, null, p, now).steps[0]?.way).toBe('repair');
  }
  expect(lookAtVerdicts(jobs, { waiting: [{ key: 'capacity', kind: 'pregate-light', why: 'room-0, avoided', code: 'placement rejected candidates' }] }, lanes, null, p, now).steps[0]?.way).toBe('repair');
});

test('when none runs, waiting age is the signal', () => {
  expect(measure([job('a', { status: 'queued', submittedAt: at(-20) }), job('b', { status: 'queued', submittedAt: at(-30) })])).toBe(25);
  expect(measure([job('a', { status: 'queued' }), job('b', { status: 'running' })])).toBeNull();
});

test('combined room-0 rejection requests room and rechecks hosts before repair', () => {
  const reason = 'cheap check running, room-0, avoided, spot draining, spot-gcp-12240239-136c5c70 busy (2 slots)';
  const jobs = [job('held', { status: 'queued' })];
  const dispatch = { waiting: [{ key: 'held', kind: 'pregate-light', lane: 'pregate', why: reason }] };
  const lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
  const p = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
  const first = lookAtVerdicts(jobs, dispatch, lanes, null, p, now);
  expect(first.steps[0]).toMatchObject({ code: 'no lane room', way: 'gate-room-request', why: `${reason} (pregate:overloaded=3)` });
  const afterFirst = lookAtVerdicts(jobs, dispatch, lanes, withAct(first.row, first.steps[0]!), p, new Date(+now + 1800000));
  expect(afterFirst.undo).toHaveLength(1);
  const second = lookAtVerdicts(jobs, dispatch, lanes, afterFirst.row, p, new Date(+now + 1800001));
  expect(second.steps[0]).toMatchObject({ code: 'no lane room', way: 'closed-hosts-recheck', why: `${reason} (pregate:overloaded=3)` });
  const afterSecond = lookAtVerdicts(jobs, dispatch, lanes, withAct(second.row, second.steps[0]!), p, new Date(+now + 3600001));
  expect(afterSecond.undo).toHaveLength(1);
  const third = lookAtVerdicts(jobs, dispatch, lanes, afterSecond.row, p, new Date(+now + 3600002));
  expect(third.steps[0]).toMatchObject({ code: 'no lane room', way: 'repair' });
});

test('only a complete comma-delimited room-0 token is normalized and explicit codes win', () => {
  const jobs = [job('held', { status: 'queued' })];
  const p = { lateMs: 1200000, settleMs: 1800000, restMs: 21600000, idsMax: 200, repairsMax: 2, windowMs: 3600000 };
  const code = (why: string, explicit?: string) => lookAtVerdicts(jobs, { waiting: [{ key: 'held', kind: 'pregate-light', lane: 'pregate', why, ...(explicit === undefined ? {} : { code: explicit }) }] }, [], null, p, now).steps[0]?.code;
  for (const reason of ['room-0', 'room-0, busy', 'busy, room-0', 'busy,room-0, draining', ' busy , room-0 , draining ']) expect(code(reason)).toBe('no lane room');
  for (const reason of ['room-01', 'room-0 unrelated', 'busy, room-01', 'busy, room-0 unrelated']) expect(code(reason)).toBe(reason);
  expect(code('busy, room-0', 'placement rejected candidates')).toBe('placement rejected candidates');
});

test('lane-cap holds expose the affected lane budget and only its room-zero evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'lane-cap-diagnostic-'));
  try {
    const result = exerciseLaneCapHold(root);
    const waiting = result.report.waiting?.find(row => row.key === result.held.key);
    expect(waiting).toMatchObject({
      code: 'lane cap',
      laneCap: { lane: 'pregate', cap: 2, occupiedSlots: 1, remainingBudget: 1, requiredSlots: 2 },
      why: 'lane cap (lane=pregate; cap=2; occupied slots=1; remaining budget=1; required slots=2)',
    });
    expect(result.verdict?.[0]).toMatchObject({
      code: 'lane cap',
      laneCap: { lane: 'pregate', cap: 2, occupiedSlots: 1, remainingBudget: 1, requiredSlots: 2 },
      why: 'lane cap (lane=pregate; cap=2; occupied slots=1; remaining budget=1; required slots=2) (pregate:overloaded=3)',
    });
    expect(result.verdict?.[0]?.why).not.toContain('test-run:unrelated=7');
    expect(result.report.launched).toHaveLength(0);
    expect(result.current?.status).toBe('queued');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('removing the lane-cap diagnostic repair makes the SimKit scene fail and restoring it passes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lane-cap-toggle-'));
  try {
    const scene = laneCapScenarios[0]!;
    const script = [
      "import { readFileSync } from 'node:fs';",
      "Bun.plugin({ name: 'strip-lane-cap-repair', setup(build) {",
      "  build.onLoad({ filter: /src\\/kit\\/gate-desk\\/index\\.ts$/ }, ({ path }) => {",
      "    const src = readFileSync(path, 'utf8');",
      "    const stripped = src.replace(/return wait\\(job,\\s*`lane cap \\([^`]+`,\\s*'lane cap', laneCap\\);/, \"return wait(job, 'lane cap');\");",
      "    return { contents: stripped, loader: 'ts' };",
      "  });",
      "} });",
      "const { simWorldScenarios } = await import('./src/ux-sim/sim-world/supervisors/goal-case-repair-088fb0bb-6172-1-proof.ts');",
      "const s = simWorldScenarios[0];",
      "const res = await s.run({ scenarioId: s.id, universeRoot: process.env.SIM_ROOT, recorder: { event() {}, step() {} } });",
      "console.log(JSON.stringify(res));",
    ].join('\n');
    const proc = Bun.spawnSync(['bun', '-e', script], {
      cwd: join(import.meta.dir, '../../..'),
      env: { ...process.env, SIM_ROOT: join(root, 'removed') },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(proc.exitCode, proc.stderr.toString()).toBe(0);
    const removed = JSON.parse(proc.stdout.toString().trim().split('\n').pop()!);
    expect(removed.ok).toBe(false);
    expect(removed.diff).toContain('lane-cap diagnostic mismatch');

    const restored = await scene.run({
      scenarioId: scene.id,
      universeRoot: join(root, 'restored'),
      recorder: { event() {}, step() {} },
    } as never);
    expect(restored).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('avoided hosts share a stable verdict without masking other errors', () => {
  const jobs = [job('avoided', { status: 'queued' })];
  const p = { lateMs: 20 * 60_000, settleMs: 30 * 60_000, restMs: 360 * 60_000, idsMax: 200, repairsMax: 2, windowMs: 60 * 60_000 }; // source: #63689
  const code = (why: string, explicit?: string) => lookAtVerdicts(jobs, { waiting: [{ key: 'avoided', kind: 'pregate-light', why, ...(explicit ? { code: explicit } : {}) }] }, [], null, p, now).steps[0]?.code;
  expect(code('host-a: avoided, host-b seats unread')).toBe('avoided');
  expect(code('host-b: avoided, host-c: avoided')).toBe('avoided');
  expect(code('host-a: avoided, unexpected error')).toBe('host-a: avoided, unexpected error');
  expect(code('host-a: avoided', 'placement rejected candidates')).toBe('placement rejected candidates');
});

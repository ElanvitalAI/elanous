import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Command } from 'commander';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { defaultTaskLauncher, registerTasksCommands, spawnDetachedConfirmed, type DetachedSpawn } from '../cli/tasks-cli.js';
import type { GraphRunOptions, GraphRunState } from '../graph-runner/runner.js';
import { debug } from '../debug/log.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { abandonedDraftReleaseNote, inspectWorkCompositionFile, WORK_WEB_APP_COMPOSITION, cardsTouchingPaths, taBudgetEnv, taBudgetWallRefusal, LAUNCH_REFUSED_BUDGET_EVENT, closeTaskCard, draftTaskOwner, handDraftClaim, handTask, launchArgs, nextMoveFor, parseChildLlm, resolveHandText, readTaskAgentState, readTaskCard, selectTaskComposition, TASK_CARD_LABEL, RUN_TAG_CHANGE_EVENT, runTagChange, taskCardLabelContext, updateTaskCard, writeTaskCards, TaskAgentStateError, TaskDraftClaimRejectedError, type DraftClaimGhPorts, type TaskCard, type TaskLaunchContext } from './task-hand.js';
import { advanceMission } from './mission.js';
import { remoteLaunchScript } from './parent-host.js';
import { addItem, checklistDevVersion } from '../release-loop/checklist.js';
import { listHarnessQueue, queueHeadBefore, type HarnessQueueDeps } from '../harness/harness-queue.js';
import { installHarnessCliCommand } from '../harness/harness-cli-command.js';
import { setUserConfigOverlay } from '../user-config.js';
import { deriveBirthIdentity, parseRunIdentityTag, runPriorityClass, validateRunIdentity, type RunIdentity } from './run-identity.js';
import { parseWorkOrder, renderWorkOrderGoal } from './work-order.js';
import { buildWorkOrder } from './work-order-build.js';
import { coordinatorShadowJournalPath, tick as tickCoordinatorShadow } from '../loops/orchestrator/coordinator-shadow.js';
import { draftReleaseComment } from '../self-dev/draft-triage-rules.js';
import { KNOWHOW_PACK_MAX_BYTES, selectKnowhowPack } from '../self-implement/knowhow-pack.js';
import { authorGoal, inspectGoalDoneBoundary, type GoalAuthorDeps } from '../self-implement/goal-author.js';
import { parseAskTargetPathHints } from '../self-dev/launch-preflight-text.js';
import { prTitle } from '../self-implement/pr-title.js';
import { collectDraftMetrics } from '../self-dev/draft-sweep.js';
import { createTempDirectoryScope } from '../test-utils/temp-dir-cleanup.js';
const tempDirectoryScope = createTempDirectoryScope();
const mkdtempSync = tempDirectoryScope.mkdtempSync;

// Keep default draft observations isolated from GitHub in the existing CLI and hand tests.
const originalPath = process.env.PATH;
let fakeGhDir: string;
beforeAll(() => {
  fakeGhDir = mkdtempSync(join(tmpdir(), 'task-hand-fake-gh-'));
  writeFileSync(join(fakeGhDir, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  process.env.PATH = `${fakeGhDir}:${originalPath ?? ''}`;
});
afterAll(() => {
  if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
  rmSync(fakeGhDir, { recursive: true, force: true });
});
afterAll(() => tempDirectoryScope.cleanup());

// MS-05 + isolated temporary git: the real tasks hand CLI decides, only the external launcher is captured.
test('tasks hand --live opt-in carries one bounded KNOWHOW pack to the first child goal without changing cards or ledgers', async () => {
  setUserConfigOverlay((config) => ({ ...config, harness: { ...config.harness, knowhowChildInjection: true } }));
  const repo = mkdtempSync(join(tmpdir(), 'task-hand-knowhow-git-'));
  const state = statePath();
  const source = join(repo, 'docs/roles/OP/KNOWHOW.md');
  mkdirSync(join(repo, 'docs/roles/OP'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(source, Array.from({ length: 4 }, (_, i) => `## K-OP-${i + 101} gate-failed\n- 상황: src/task-agent/task-hand.ts gate-failed.\n- 처방: 원문 ${i + 1} 확인.\n- 출처: 격리 시험 · 상태: active`).join('\n'));
  const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
  const originalHash = hash(source);
  const operationalFiles = ['seat-state/OP/know-candidates.md', 'docs/roles/OP/KNOWHOW.md', 'docs/roles/MK/KNOWHOW.md', 'docs/roles/TC/KNOWHOW.md', 'docs/roles/UX/KNOWHOW.md'];
  const operationalHashes = operationalFiles.map((file) => {
    try { return [file, hash(resolve(import.meta.dir, '../..', file))]; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [file, null]; throw error; }
  });
  const input = liveGoal('대상 경로: src/task-agent/task-hand.ts\n실패 서명: gate-failed');
  const pack = selectKnowhowPack(repo, input);
  expect(pack.ids).toEqual(['K-OP-101', 'K-OP-102', 'K-OP-103']);
  expect(pack.bytes).toBe(Buffer.byteLength(pack.text, 'utf8'));
  expect(pack.bytes).toBeLessThanOrEqual(KNOWHOW_PACK_MAX_BYTES);
  const calls: Array<{ args: string[]; context?: TaskLaunchContext }> = [];
  const observations: Array<{ event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'task-hand-knowhow-pack', emit: (rec) => {
    if (rec.category === 'task-agent' && rec.event === 'knowhow-pack') observations.push(rec);
  } });
  try {
    const handed = await cli(['tasks', 'hand', input, '--project', 'isolated', '--target', repo, '--live', '--json'], {
      taskStatePath: state, taskLauncher: (args, _cwd, context) => { calls.push({ args, context }); return { runId: context!.runId }; },
    });
    expect(handed.code ?? 0).toBe(0);
    const result = JSON.parse(handed.lines[0]!) as { card: TaskCard; move: { command: string[] } };
    expect(Object.keys(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(state).tasks)).toEqual([result.card.id]);
    expect(readTaskCard(result.card.id, state)?.text).toBe(input);
    expect(result.card.text).toBe(input);
    expect(result.move.command.at(-1)).toBe(input);
    expect(calls).toHaveLength(1);
    const firstGoal = `${input}\n\n${pack.text}`;
    expect(calls[0]!.args.at(-1)).toBe(firstGoal);
    expect(calls[0]!.context!.podGoal).toBe(firstGoal);
    expect(firstGoal.startsWith('대상 경로: src/task-agent/task-hand.ts')).toBe(true);
    expect(parseAskTargetPathHints(firstGoal)).toEqual(['src/task-agent/task-hand.ts']);
    expect(prTitle(firstGoal)).toBe(prTitle(input));
    expect(calls[0]!.args.at(-1)!.split('[KNOWHOW-PACK v1').length - 1).toBe(1);
    expect(observations).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ ids: pack.ids, bytes: pack.bytes, injected: true,
      reason: 'selected', repoPath: repo, repoRevision: null }) }));
    expect(hash(source)).toBe(originalHash);
    expect(operationalFiles.map((file) => {
      try { return [file, hash(resolve(import.meta.dir, '../..', file))]; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [file, null]; throw error; }
    })).toEqual(operationalHashes);

    const repeated = await cli(['tasks', 'hand', firstGoal, '--project', 'isolated', '--target', repo, '--live', '--json'], {
      taskStatePath: state, taskLauncher: (args, _cwd, context) => { calls.push({ args, context }); return { runId: context!.runId }; },
    });
    expect(repeated.code ?? 0).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.args.at(-1)).toBe(firstGoal);
    expect(calls[1]!.context!.podGoal).toBe(firstGoal);
    expect(observations.at(-1)?.data).toMatchObject({ ids: [], bytes: 0, injected: false });
    const evidenceOnly = liveGoal('대상 경로: src/unrelated.ts\n완료 경계 증거 명령: bun test src/task-agent/task-hand.ts');
    const unrelated = await cli(['tasks', 'hand', evidenceOnly, '--project', 'isolated', '--target', repo, '--live', '--json'], {
      taskStatePath: state, taskLauncher: (args, _cwd, context) => { calls.push({ args, context }); return { runId: context!.runId }; },
    });
    expect(unrelated.code ?? 0).toBe(0);
    expect(calls[2]!.args.at(-1)).toBe(evidenceOnly);
    expect(calls[2]!.context!.podGoal).toBe(evidenceOnly);
    expect(observations.at(-1)?.data).toMatchObject({ ids: [], bytes: 0, injected: false });
    expect(hash(source)).toBe(originalHash);
    expect(operationalFiles.map((file) => {
      try { return [file, hash(resolve(import.meta.dir, '../..', file))]; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [file, null]; throw error; }
    })).toEqual(operationalHashes);

    const shadow = await cli(['tasks', 'hand', input, '--project', 'isolated', '--target', repo, '--json'], {
      taskStatePath: state, taskLauncher: (args) => { calls.push({ args }); },
    });
    expect(shadow.code ?? 0).toBe(0);
    expect(calls).toHaveLength(3);
    expect((JSON.parse(shadow.lines[0]!) as { move: { command: string[] } }).move.command.at(-1)).toBe(input);
    expect(observations).toHaveLength(3);

    const otherRoot = compositionFixture('artifact');
    const rejected = await cli(['tasks', 'hand', input, '--project', 'isolated', '--target', repo, '--completion', 'artifact', '--live', '--json'], {
      taskStatePath: state, taskCompositionRoot: otherRoot, taskLauncher: (args) => { calls.push({ args }); },
    });
    expect(rejected.code).toBe(1);
    expect(rejected.lines.join('\n')).toContain('조합 실행기 없음');
    expect(calls).toHaveLength(3);
    expect(observations).toHaveLength(3);
    expect(hash(source)).toBe(originalHash);
    expect(operationalFiles.map((file) => {
      try { return [file, hash(resolve(import.meta.dir, '../..', file))]; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [file, null]; throw error; }
    })).toEqual(operationalHashes);
  } finally { setUserConfigOverlay(null); off(); rmSync(repo, { recursive: true, force: true }); }
});

test('projectless live hand selects knowhow from harness.defaultRepo', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'task-hand-default-knowhow-'));
  const state = statePath();
  mkdirSync(join(repo, 'docs/roles/TC'), { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'docs/roles/TC/KNOWHOW.md'),
    '## K-TC-919 default repo\n- 상황: src/task-agent/task-hand.ts no-progress.\n- 출처: 격리 시험 · 상태: active\n');
  execFileSync('git', ['-C', repo, 'add', '--', 'docs/roles/TC/KNOWHOW.md']);
  execFileSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'knowhow fixture']);
  const repoRevision = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const goal = liveGoal('대상 경로: src/task-agent/task-hand.ts\n실패 서명: no-progress');
  const goals: string[] = [];
  const observations: Array<{ data?: unknown }> = [];
  const off = debug.registerSink({ name: 'task-hand-default-knowhow', emit: (record) => {
    if (record.category === 'task-agent' && record.event === 'knowhow-pack') observations.push(record);
  } });
  setUserConfigOverlay((config) => ({ ...config, harness: { ...config.harness, defaultRepo: repo } }));
  try {
    const handed = await cli(['tasks', 'hand', goal, '--live', '--json'], {
      taskStatePath: state, taskLauncher: (args, _cwd, context) => { goals.push(args.at(-1)!); return { runId: context!.runId }; },
    });
    expect(handed.code ?? 0).toBe(0);
    expect(goals[0]).toBe(goal);
    expect(observations.at(-1)?.data).toMatchObject({ ids: ['K-TC-919'], injected: false, reason: 'selected', repoPath: repo, repoRevision });
  } finally { setUserConfigOverlay(null); off(); rmSync(repo, { recursive: true, force: true }); }
});

test('only a unique launched code-PR card owns the PR or its opening run', () => {
  const base: TaskCard = { id: 'ta-one', text: 'draft', createdAt: '2026-10-10T00:00:00Z',
    status: 'launched', history: [], seat: 'UX', runId: 'parent', runChildId: 'child', pr: { number: 19 } };
  expect(draftTaskOwner([base], { number: 19 })).toBe(base);
  expect(draftTaskOwner([base], { number: 20, runId: 'child' })).toBe(base);
  expect(draftTaskOwner([base], { number: 20, runId: 'parent' })).toBe(base);
  expect(draftTaskOwner([{ ...base, runId: undefined }], { number: 19 })?.seat).toBe('UX');
  expect(draftTaskOwner([base, { ...base, id: 'ta-two' }], { number: 19 })).toBeUndefined();
  expect(draftTaskOwner([{ ...base, status: 'failed' }], { number: 19 })).toBeUndefined();
  expect(draftTaskOwner([{ ...base, completion: 'research-report' }], { number: 19 })).toBeUndefined();
  expect(draftTaskOwner([{ ...base, seat: undefined }], { number: 19 })).toBeUndefined();
});

function statePath(): string {
  return join(mkdtempSync(join(tmpdir(), 'task-hand-')), 'task-agent-actions.json');
}

function liveGoal(text: string): string {
  return `${text}\n- 완료 경계 코드: src/task-agent/task-hand.ts live hand 조건을 판정한다\n- 완료 경계 실물: 카드가 발사 전 완료 경계를 요구한다\n- 완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts`;
}

function fakeDraftMetrics(counts: Record<string, number>) {
  const drafts = Object.entries(counts).flatMap(([seat, count]) => Array.from({ length: count }, (_, i) => ({
    number: 0, branch: `self-impl/${seat}-${i}`, title: 'draft', labels: [`elanous:seat-${seat}`], createdAt: '2026-01-01T00:00:00Z',
  }))).map((draft, i) => ({ ...draft, number: i + 1 }));
  return (now: Date) => collectDraftMetrics('fake/repo', {
    listDrafts: async (page) => page === 1 ? drafts : [],
    listRecentClosed: async () => [],
    getActiveClaimOwner: async () => undefined,
  }, now);
}

test('DRAFT-WIP-LIMIT-1: live hand refuses observed needsOwner 16 before card creation and launch', async () => {
  const path = statePath();
  let launches = 0;
  const draftMetrics = fakeDraftMetrics({ MK: 16 });
  await expect(handTask({ id: 'ta-draft-cap', text: liveGoal('ship it'), seat: 'MK', live: true,
    statePath: path, draftMetrics, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } }))
    .rejects.toThrow('needs-owner MK: 16 > 15');
  expect(readTaskCard('ta-draft-cap', path)).toBeUndefined();
  expect(launches).toBe(0);
});

test('DRAFT-WIP-LIMIT-1: boundary, seat isolation and unobserved census allow live launches', async () => {
  for (const [name, draftMetrics] of [
    ['boundary', fakeDraftMetrics({ MK: 15 })],
    ['other-seat', fakeDraftMetrics({ MK: 1, TC: 16 })],
    ['unavailable', async () => { throw new Error('census unavailable'); }],
    ['missing', async () => ({ needsOwnerBySeat: undefined })],
  ] as const) {
    const path = statePath();
    let launches = 0;
    const result = await handTask({ id: `ta-draft-${name}`, text: liveGoal('ship it'), seat: 'MK', live: true,
      statePath: path, draftMetrics, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } });
    expect(result.launched).toBe(true);
    expect(readTaskCard(`ta-draft-${name}`, path)?.status).toBe('launched');
    expect(launches).toBe(1);
  }
});

test('DRAFT-WIP-LIMIT-1: shadow does not observe or block drafts', async () => {
  const path = statePath();
  let observations = 0;
  let launches = 0;
  const result = await handTask({ id: 'ta-draft-shadow', text: liveGoal('ship it'), seat: 'MK', statePath: path,
    draftMetrics: async () => { observations++; return { needsOwnerBySeat: { MK: 16 } }; },
    launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } });
  expect(result).toMatchObject({ mode: 'shadow', launched: false });
  expect(readTaskCard('ta-draft-shadow', path)).toBeDefined();
  expect(observations).toBe(0);
  expect(launches).toBe(0);
});

function compositionFixture(kind: string, launcher: 'harness-say' | 'graph-run' = 'harness-say'): string {
  const root = mkdtempSync(join(tmpdir(), 'task-composition-'));
  const work = join(root, 'graphs', 'work');
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, `${kind}.yaml`), `graph_id: work-${kind}\nversion: 1\nlauncher: ${launcher}\nentry_node: done\nterminal_nodes: [done]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n`);
  return root;
}

function fakeGraphRunState(status: GraphRunState['status'], runId: string): GraphRunState {
  return { graphId: 'work-research-report', runId, status, path: [], nodes: [], executed: 0, dryRun: false, statePath: join(mkdtempSync(join(tmpdir(), 'graph-run-state-')), 'run.json') };
}

test('2판 조합(MAKE-CODE-UNIT-THIN): code-pr 는 make-code@1 graph run 안에서 기존 harness say 인자 그대로 발사한다', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-graph-config-'));
  setElanousConfigDir(config);
  try {
  const selected = selectTaskComposition('code-pr');
  expect(selected).toMatchObject({ composition: { file: 'graphs/work/code-pr.yaml', version: 2 }, launcher: 'graph-run',
    unitsResolved: true, missingUnits: [] });
  const path = statePath();
  const calls: string[][] = [];
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'graph-select-code-test', emit: (rec) => { if (rec.category === 'task-agent.graph-select') events.push(rec); } });
  let result: Awaited<ReturnType<typeof handTask>>;
  try {
    const text = 'ship code\n완료 경계 코드: src/task-agent/task-hand.ts 변경\n완료 경계 실물: code-pr 카드 발사\n완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts';
    result = await handTask({ text, seat: 'MK', statePath: path, live: true, preflightGoalDoneBoundary: true,
      launcher: (args, _cwd, launchContext) => { calls.push(args); return { runId: launchContext?.runId }; } });
    expect(result).toMatchObject({ mode: 'live', launched: true, card: { status: 'launched' } });
    expect(calls[0]?.at(-1)).toBe(text);
  } finally { off(); }
  expect(calls).toEqual([['harness', 'say', '--seat', 'MK', '--substrate', 'pod', '--merge-by-host', result.card.text]]);
  expect(calls).toHaveLength(1);
  expect(readTaskCard(result.card.id, path)).toMatchObject({ composition: { file: 'graphs/work/code-pr.yaml', version: 2 },
    graphSelectedBy: 'completion', unitsResolved: true, missingUnits: [],
    compositionRun: { graphId: 'work-code-pr', status: 'done', exit: 'launched' } });
  expect(events).toContainEqual(expect.objectContaining({ event: 'composition-selected', data: expect.objectContaining({
    completion: 'code-pr', file: 'graphs/work/code-pr.yaml', unitsResolved: selected.unitsResolved, missingUnits: selected.missingUnits,
  }) }));
  } finally { resetElanousConfigDir(); }
});

test('live hand 완료 경계 누락은 범위 기반 초안을 카드와 발사 목표에 기록한다', async () => {
  const path = statePath();
  let launches = 0;
  let launchedGoal = '';
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'task-done-boundary-test', emit: (record) => events.push(record) });
  let result: Awaited<ReturnType<typeof handTask>>;
  try {
    result = await handTask({ id: 'ta-20261018-boundary', text: '대상 경로: src/task-agent/task-hand.ts',
      checklistId: 'AUT-AC-BOUNDARY-MISSING', live: true, statePath: path,
      preflightGoalDoneBoundary: true, launcher: (args, _cwd, launchContext) => { launches++; launchedGoal = args.at(-1) ?? ''; return { runId: launchContext?.runId }; } });
  } finally { off(); }
  expect(launches).toBe(1);
  expect(result!.launched).toBe(true);
  expect(result!.card.text).toContain('- 완료 경계 코드:');
  expect(result!.card.text).toContain('- 완료 경계 실물:');
  expect(result!.card.text).toContain('- 완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts');
  expect(launchedGoal).toBe(result!.card.text);
  expect(readTaskCard(result!.card.id, path)?.text).toBe(result!.card.text);
  expect(events).toContainEqual(expect.objectContaining({ category: 'task-agent.hand', event: 'boundary-autodrafted',
    data: expect.objectContaining({ taskId: result!.card.id, labels: ['완료 경계 코드', '완료 경계 실물', '완료 경계 증거 명령'] }) }));
});

test('live hand 완료 경계 증거 명령의 결과 장식을 지우고 정규 명령으로 발사한다', async () => {
  const plainPath = statePath();
  let plainLaunches = 0;
  const plain = await handTask({ id: 'ta-20261021-evidence-plain', text: liveGoal('ship it'),
    live: true, preflightGoalDoneBoundary: true, statePath: plainPath,
    launcher: (_args, _cwd, launchContext) => { plainLaunches++; return { runId: launchContext?.runId }; } });
  expect(plain).toMatchObject({ mode: 'live', launched: true });
  expect(plainLaunches).toBe(1);

  const boundaryLines = liveGoal('ship it').split('\n').slice(0, -1);
  const decorated = [
    'bun test src/task-agent/task-hand.test.ts → 0 fail',
    'bun test src/task-agent/task-hand.test.ts · typecheck PASS',
    '`bun test src/task-agent/task-hand.test.ts` → 0 fail · typecheck PASS',
  ];
  for (const [index, value] of decorated.entries()) {
    const path = statePath();
    let launches = 0;
    const text = [...boundaryLines, `- 완료 경계 증거 명령: ${value}`].join('\n');
    const result = await handTask({ id: `ta-20261021-evidence-${index}`, text, live: true, preflightGoalDoneBoundary: true,
      statePath: path, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } });
    expect(result.launched).toBe(true);
    expect(launches).toBe(1);
    expect(readTaskCard(`ta-20261021-evidence-${index}`, path)?.text).toContain('완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts');
  }
});

test('알 수 없는 증거 명령 접미는 정규 명령으로 추측하지 않고 hand 전에 거부한다', async () => {
  const path = statePath();
  let launches = 0;
  const text = `${liveGoal('ship it')} → arbitrary result`;
  await expect(handTask({ id: 'ta-20261025-evidence-unknown', text, live: true,
    preflightGoalDoneBoundary: true, statePath: path, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } }))
    .rejects.toThrow('goal-revision-required');
  expect(launches).toBe(0);
  expect(readTaskCard('ta-20261025-evidence-unknown', path)).toBeUndefined();
});

test('중복 증거 명령 중 하나라도 위험한 연산자면 goal author와 hand가 함께 거부한다', async () => {
  const path = statePath();
  let launches = 0;
  const text = `${liveGoal('ship it')}\n완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts; rm -rf target`;
  await expect(handTask({ id: 'ta-20261101-evidence-duplicate-unsafe', text, live: true,
    preflightGoalDoneBoundary: true, statePath: path, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } }))
    .rejects.toThrow('goal-revision-required');
  expect(launches).toBe(0);
  expect(readTaskCard('ta-20261101-evidence-duplicate-unsafe', path)).toBeUndefined();
});

test('live hand 골 첫 줄은 «대상 경로:» 뒤 경로 목록만 받는다 — 괄호·줄번호·덧말은 이유를 붙여 카드 기록·launcher 호출 전에 거부한다', async () => {
  const plainPath = statePath();
  let plainLaunches = 0;
  const plain = await handTask({ id: 'ta-20261024-first-line-plain',
    text: liveGoal('대상 경로: src/task-agent/task-hand.ts · src/task-agent/task-hand.test.ts'),
    live: true, preflightGoalDoneBoundary: true, statePath: plainPath,
    launcher: (_args, _cwd, launchContext) => { plainLaunches++; return { runId: launchContext?.runId }; } });
  expect(plain).toMatchObject({ mode: 'live', launched: true });
  expect(plainLaunches).toBe(1);

  // 공백이 든 «경로 자체»는 덧말이 아니다 — 이 축이 새로 막지 않는다(지금과 같은 동작).
  const spacedPath = statePath();
  let spacedLaunches = 0;
  const spaced = await handTask({ id: 'ta-20261024-first-line-spaced-path',
    text: liveGoal('대상 경로: docs/MANUAL session start.md'), live: true, preflightGoalDoneBoundary: true,
    statePath: spacedPath, launcher: (_args, _cwd, launchContext) => { spacedLaunches++; return { runId: launchContext?.runId }; } });
  expect(spaced).toMatchObject({ mode: 'live', launched: true });
  expect(spacedLaunches).toBe(1);

  const decorated = [
    { value: 'src/task-agent/task-hand.ts (핵심) · src/task-agent/task-hand.test.ts', reason: '괄호 장식' },
    { value: 'src/task-agent/task-hand.ts:1291-1302 · src/task-agent/task-hand.test.ts', reason: '줄번호' },
    { value: 'src/task-agent/task-hand.ts → 첫 줄만 · src/task-agent/task-hand.test.ts', reason: '덧말' },
    { value: 'src/task-agent/task-hand.ts 코드만 · src/task-agent/task-hand.test.ts', reason: '덧말(공백 섞임)' },
  ];
  for (const [index, { value, reason }] of decorated.entries()) {
    const path = statePath();
    let launches = 0;
    const id = `ta-20261024-first-line-${index}`;
    await expect(handTask({ id, text: liveGoal(`대상 경로: ${value}`), live: true, preflightGoalDoneBoundary: true,
      statePath: path, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } }))
      .rejects.toThrow(`goal-revision-required: 골 첫 줄은 «대상 경로:» 뒤에 경로 목록만 적어야 한다 ${reason}:`);
    expect(launches).toBe(0);
    expect(readTaskCard(id, path)).toBeUndefined();
  }
});

test('shadow hand는 완료 경계 없는 문면도 카드로만 기록하고 발사하지 않는다', async () => {
  const path = statePath();
  let launches = 0;
  const result = await handTask({ id: 'ta-20261018-boundary-shadow', text: '대상 경로: src/task-agent/task-hand.ts',
    statePath: path, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } });
  expect(result).toMatchObject({ mode: 'shadow', launched: false });
  expect(launches).toBe(0);
  expect(readTaskCard(result.card.id, path)).toMatchObject({ status: 'handed' });
});

test('단위 해석은 러너 resolveUnit 규칙으로 id·판을 확인하고 실제 단위가 생기면 true가 된다', () => {
  const root = mkdtempSync(join(tmpdir(), 'task-composition-units-'));
  const work = join(root, 'graphs', 'work');
  const units = join(work, 'units');
  mkdirSync(units, { recursive: true });
  const graph = `graph_id: work-artifact\nversion: 2\nentry_node: make\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: make, kind: subgraph, recipe: none, max_visits: 1, call: worker@2, budget: { inner_steps: 3 }, contract: { inputs: [ask], outputs: [result] } }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: make, on: outcome, map: { done: done, failed: failed } }\n`;
  writeFileSync(join(work, 'artifact.yaml'), graph);
  writeFileSync(join(units, 'worker.yaml'), 'graph_id: worker\nversion: 1\nunit: { inputs: [ask], outputs: [result], exits: [done, failed] }\nentry_node: done\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  expect(selectTaskComposition('artifact', root)).toMatchObject({ composition: { file: 'graphs/work/artifact.yaml', version: 2 }, unitsResolved: false, missingUnits: ['worker@2'] });
  writeFileSync(join(units, 'worker.yaml'), 'graph_id: worker\nversion: 2\nunit: { inputs: [ask], outputs: [result], exits: [done, failed] }\nentry_node: done\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  expect(selectTaskComposition('artifact', root)).toMatchObject({ unitsResolved: true, missingUnits: [] });
  writeFileSync(join(units, 'worker.yaml'), 'graph_id: worker\nversion: 2\nunit: { inputs: [ask], outputs: [result], exits: [done, failed] }\nentry_node: nested\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: nested, kind: subgraph, recipe: none, max_visits: 1, call: nested@1, budget: { inner_steps: 3 }, contract: { inputs: [], outputs: [] } }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: nested, on: outcome, map: { done: done, failed: failed } }\n');
  expect(selectTaskComposition('artifact', root)).toMatchObject({ unitsResolved: false, missingUnits: ['nested@1'] });
  writeFileSync(join(units, 'nested.yaml'), 'graph_id: nested\nversion: 1\nunit: { inputs: [], outputs: [], exits: [done, failed] }\nentry_node: done\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  expect(selectTaskComposition('artifact', root)).toMatchObject({ unitsResolved: true, missingUnits: [] });
  writeFileSync(join(units, 'nested.yaml'), 'graph_id: nested\nversion: 1\nunit: { inputs: [extra], outputs: [], exits: [done, failed] }\nentry_node: done\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges: []\n');
  expect(selectTaskComposition('artifact', root)).toMatchObject({ unitsResolved: false, missingUnits: [],
    error: expect.stringContaining('unit contract mismatch') });
  writeFileSync(join(units, 'worker.yaml'), 'graph_id: worker\nversion: 2\nunit: { inputs: [ask], outputs: [result], exits: [done, failed] }\nentry_node: absent\nterminal_nodes: [done, failed]\nnodes: []\nedges: []\n');
  expect(selectTaskComposition('artifact', root)).toMatchObject({ unitsResolved: false, missingUnits: [],
    error: expect.stringContaining('조합 단위 해석 오류') });
});

test('cardFields의 런타임 추가 필드는 선택된 조합과 종결 종류를 덮어쓰지 못한다', async () => {
  const injectedFields = { goalId: 'goal-1', completion: 'artifact' as const,
    composition: { file: 'graphs/work/artifact.yaml', version: 99 }, graphSelectedBy: 'completion' as const,
    unitsResolved: false, missingUnits: ['fake@1'], status: 'failed' as const };
  // MAKE-CODE-UNIT-THIN — code-pr 의 harness-say 조합 fixture 는 이제 거부되므로 저장소의 실제 code-pr 조합을 쓴다.
  const result = await handTask({ text: 'ship code', statePath: statePath(),
    cardFields: injectedFields });
  expect(result.card).toMatchObject({ goalId: 'goal-1', status: 'handed',
    composition: { file: 'graphs/work/code-pr.yaml', version: 2 }, unitsResolved: true, missingUnits: [] });
  expect(result.card.completion).toBeUndefined();
});

test('깨진 조합 YAML과 단위 해석 오류는 실패 카드·선택 관측에 남고 발사하지 않는다', async () => {
  const root = compositionFixture('artifact');
  const file = join(root, 'graphs', 'work', 'artifact.yaml');
  const path = statePath();
  writeFileSync(file, 'graph_id: [broken\n');
  let launched = 0;
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'graph-select-invalid-test', emit: (rec) => { if (rec.category === 'task-agent.graph-select') events.push(rec); } });
  try {
    await expect(handTask({ id: 'ta-bad-composition', text: 'artifact', completion: 'artifact',
      compositionRoot: root, statePath: path, live: true, launcher: (_args, _cwd, launchContext) => { launched++; return { runId: launchContext?.runId }; } })).rejects.toThrow('조합 오류');
  } finally { off(); }
  expect(launched).toBe(0);
  expect(readTaskCard('ta-bad-composition', path)).toMatchObject({ status: 'failed',
    composition: { file: 'graphs/work/artifact.yaml', version: null }, graphSelectedBy: 'completion',
    unitsResolved: false, missingUnits: [], history: [{ event: 'composition-invalid', detail: expect.stringContaining('조합 오류') }] });
  expect(events).toContainEqual(expect.objectContaining({ event: 'composition-invalid', data: expect.objectContaining({ error: expect.stringContaining('조합 오류') }) }));

  writeFileSync(file, 'graph_id: work-artifact\nversion: 1\nlauncher: harness-say\nentry_node: invoke\nterminal_nodes: [done]\nnodes:\n  - { node_id: invoke, kind: subgraph, recipe: none, max_visits: 1, call: worker@1, budget: { inner_steps: 1 }, contract: { inputs: [], outputs: [] } }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: invoke, on: outcome, map: { done: done } }\n');
  const units = join(root, 'graphs', 'work', 'units');
  mkdirSync(units);
  writeFileSync(join(units, 'worker.yaml'), 'graph_id: worker\nversion: 1\nentry_node: absent\nterminal_nodes: []\nnodes: []\nedges: []\nunit: { inputs: [], outputs: [], exits: [done] }\n');
  await expect(handTask({ id: 'ta-bad-unit', text: 'artifact', completion: 'artifact',
    compositionRoot: root, statePath: path, live: true, launcher: (_args, _cwd, launchContext) => { launched++; return { runId: launchContext?.runId }; } })).rejects.toThrow('조합 단위 해석 오류');
  expect(launched).toBe(0);
  expect(readTaskCard('ta-bad-unit', path)).toMatchObject({ status: 'failed',
    composition: { file: 'graphs/work/artifact.yaml', version: 1 }, unitsResolved: false, missingUnits: [],
    history: [{ event: 'composition-invalid', detail: expect.stringContaining('조합 단위 해석 오류') }] });
});

test('조합 읽기 오류와 code-pr launcher 누락도 실패 카드와 오류 관측에 남긴다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-composition-read-error-'));
  mkdirSync(join(root, 'graphs', 'work', 'artifact.yaml'), { recursive: true });
  const path = statePath();
  const events: string[] = [];
  const off = debug.registerSink({ name: 'graph-select-read-error-test', emit: rec => {
    if (rec.category === 'task-agent.graph-select') events.push(rec.event);
  } });
  try {
    await expect(handTask({ id: 'ta-read-error', text: 'artifact', completion: 'artifact',
      compositionRoot: root, statePath: path })).rejects.toThrow('조합 읽기 오류');
    expect(readTaskCard('ta-read-error', path)).toMatchObject({ status: 'failed',
      composition: { file: 'graphs/work/artifact.yaml', version: null },
      history: [{ event: 'composition-invalid', detail: expect.stringContaining('조합 읽기 오류') }] });

    const codeRoot = compositionFixture('code-pr');
    const codeFile = join(codeRoot, 'graphs', 'work', 'code-pr.yaml');
    writeFileSync(codeFile, readFileSync(codeFile, 'utf8').replace('launcher: harness-say\n', ''));
    await expect(handTask({ id: 'ta-no-launcher', text: 'code', compositionRoot: codeRoot,
      statePath: path })).rejects.toThrow('launcher 없음');
    expect(readTaskCard('ta-no-launcher', path)).toMatchObject({ status: 'failed',
      history: [{ event: 'composition-invalid', detail: expect.stringContaining('launcher 없음') }] });
  } finally { off(); }
  expect(events).toEqual(['composition-invalid', 'composition-invalid']);
});

test('없는 조합은 발사 전 거부하고 카드·관측에 이유를 남긴다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'task-composition-missing-'));
  const path = statePath();
  let launched = 0;
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'graph-select-missing-test', emit: (rec) => { if (rec.category === 'task-agent.graph-select') events.push(rec); } });
  try {
    await expect(handTask({ id: 'ta-missing-composition', text: 'watch', completion: 'watch-brief',
      statePath: path, compositionRoot: root, live: true, launcher: (_args, _cwd, launchContext) => { launched++; return { runId: launchContext?.runId }; } })).rejects.toThrow('조합 없음');
  } finally { off(); }
  expect(launched).toBe(0);
  expect(readTaskCard('ta-missing-composition', path)).toMatchObject({ status: 'failed', completion: 'watch-brief',
    history: [{ event: 'composition-missing', detail: '조합 없음: graphs/work/watch-brief.yaml' }] });
  expect(events).toContainEqual(expect.objectContaining({ event: 'composition-missing', data: expect.objectContaining({
    completion: 'watch-brief', file: 'graphs/work/watch-brief.yaml', unitsResolved: false, missingUnits: [],
  }) }));
  for (const kind of ['artifact', 'research-report', 'ops-action', 'content', 'decision-support', 'deliverable'] as const) {
    await expect(handTask({ text: 'task', completion: kind, statePath: path, compositionRoot: root })).rejects.toThrow(`조합 없음: graphs/work/${kind}.yaml`);
  }
});

test('WORK-WEBAPP-GRAPH-RUN: graphs/work/web-app.yaml 은 graph-run 전용이며 harness-say·무단 launcher 는 거부한다', () => {
  expect(inspectWorkCompositionFile(WORK_WEB_APP_COMPOSITION)).toMatchObject({
    composition: { file: WORK_WEB_APP_COMPOSITION, version: 1 },
    launcher: 'graph-run',
    unitsResolved: true,
    missingUnits: [],
  });
  const retiredRoot = compositionFixture('web-app', 'harness-say');
  expect(inspectWorkCompositionFile(WORK_WEB_APP_COMPOSITION, retiredRoot)).toMatchObject({
    composition: { file: WORK_WEB_APP_COMPOSITION, version: 1 },
    unitsResolved: false,
    error: expect.stringContaining('조합 실행기 은퇴'),
  });
  const missingLauncherRoot = mkdtempSync(join(tmpdir(), 'task-webapp-no-launcher-'));
  mkdirSync(join(missingLauncherRoot, 'graphs', 'work'), { recursive: true });
  writeFileSync(
    join(missingLauncherRoot, WORK_WEB_APP_COMPOSITION),
    readFileSync(join(process.cwd(), WORK_WEB_APP_COMPOSITION), 'utf8').replace('launcher: graph-run\n', ''),
  );
  expect(inspectWorkCompositionFile(WORK_WEB_APP_COMPOSITION, missingLauncherRoot)).toMatchObject({
    composition: { file: WORK_WEB_APP_COMPOSITION, version: 1 },
    unitsResolved: false,
    error: expect.stringContaining('launcher 없음'),
  });
  rmSync(missingLauncherRoot, { recursive: true, force: true });
});

test('2판 graph-run 조합(research-report)은 선택된 조합 경로로 실제 graph run(runGraph)을 발사한다', async () => {
  const root = compositionFixture('research-report', 'graph-run');
  const graphPath = join(root, 'graphs', 'work', 'research-report.yaml');
  const path = statePath();
  const calls: Array<{ path: string; options: GraphRunOptions }> = [];
  let sayLaunches = 0;
  const result = await handTask({ id: 'ta-graph-run-live', text: 'report', completion: 'research-report',
    compositionRoot: root, statePath: path, live: true, project: { id: 'fixture-project', target: root },
    launcher: (_args, _cwd, launchContext) => { sayLaunches++; return { runId: launchContext?.runId }; },   // harness say 발사기는 graph-run 조합에 불리지 않는다
    graphRunner: async (launchedPath, options) => {
      calls.push({ path: launchedPath, options });
      return fakeGraphRunState('done', options.runId!);
    } });
  expect(sayLaunches).toBe(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.path).toBe(graphPath);
  expect(calls[0]!.options).toMatchObject({ input: { ask: 'report', context: { worktree: root }, prior: {} }, quiet: true });
  expect(calls[0]!.options.runId).toStartWith('run-');
  expect(result).toMatchObject({ mode: 'live', launched: true, card: { status: 'launched', runId: calls[0]!.options.runId } });
  expect(result.move).toEqual({ kind: 'launch', command: ['graph', 'run', graphPath], reason: expect.stringContaining('graph-run') });
  const stored = readTaskCard('ta-graph-run-live', path)!;
  expect(stored).toMatchObject({ status: 'launched', completion: 'research-report',
    composition: { file: 'graphs/work/research-report.yaml', version: 1 }, graphSelectedBy: 'completion',
    unitsResolved: true, missingUnits: [], runId: calls[0]!.options.runId });
  expect(stored.history.some((item) => item.event === 'launch' && item.detail === `graph run ${graphPath} (run ${calls[0]!.options.runId})`)).toBe(true);
  expect(stored.history.some((item) => item.event === 'run-bound')).toBe(true);
  // 더 이상 '조합 실행기 없음' 거부가 아니다.
  expect(stored.history.some((item) => item.event === 'composition-launcher-unavailable')).toBe(false);
});

test('graph-run 조합이 단위를 해석하지 못하면 구체 blocker 실패 카드를 남기고 발사하지 않는다', async () => {
  const root = compositionFixture('research-report', 'graph-run');
  const file = join(root, 'graphs', 'work', 'research-report.yaml');
  writeFileSync(file, `graph_id: work-research-report\nversion: 1\nlauncher: graph-run\nentry_node: invoke\nterminal_nodes: [done]\nnodes:\n  - { node_id: invoke, kind: subgraph, recipe: none, max_visits: 1, call: worker@1, budget: { inner_steps: 1 }, contract: { inputs: [], outputs: [] } }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: invoke, on: outcome, map: { done: done } }\n`);
  const path = statePath();
  let launched = 0;
  await expect(handTask({ id: 'ta-graph-run-missing-unit', text: 'report', completion: 'research-report',
    compositionRoot: root, statePath: path, live: true,
    graphRunner: async () => { launched++; return fakeGraphRunState('done', 'run-x'); } }))
    .rejects.toThrow('조합 단위 미해석');
  expect(launched).toBe(0);
  expect(readTaskCard('ta-graph-run-missing-unit', path)).toMatchObject({ status: 'failed',
    composition: { file: 'graphs/work/research-report.yaml', version: 1 }, graphSelectedBy: 'completion',
    unitsResolved: false, missingUnits: ['worker@1'],
    history: [{ event: 'composition-launcher-unavailable', detail: expect.stringContaining('worker@1') }] });
});

test('graph run이 실패 상태로 끝나면 구체 blocker를 실패 카드에 기록한다(임의 성공 아님)', async () => {
  const root = compositionFixture('research-report', 'graph-run');
  const path = statePath();
  const result = await handTask({ id: 'ta-graph-run-failed-state', text: 'report', completion: 'research-report',
    compositionRoot: root, statePath: path, live: true,
    graphRunner: async (_launchedPath, options) => ({ ...fakeGraphRunState('failed', options.runId!), path: ['make-doc'],
      nodes: [{ nodeId: 'make-doc', ok: false, exit: null, executed: false,
        error: 'unit input missing: make-doc.context', reason: 'unit input missing: make-doc.context',
        failure: { errorCode: 'GRAPH_UNIT_INPUT_MISSING', message: 'unit input missing: make-doc.context', stage: 'unit-invocation' } }] }) });
  expect(result.launched).toBe(true);
  const stored = readTaskCard('ta-graph-run-failed-state', path)!;
  const failureDetail = 'graph run 종료 상태 failed — 마지막 node make-doc (ok=false) — GRAPH_UNIT_INPUT_MISSING: unit input missing: make-doc.context';
  expect(stored.status).toBe('failed');
  expect(stored.history.at(-1)).toMatchObject({ event: 'graph-run-failed', detail: failureDetail });
  expect(result.move.reason).toBe(failureDetail);
});

test('graph run 진입점(runGraph)이 던지면 launch-failed 카드에 구체 사유를 남긴다', async () => {
  const root = compositionFixture('research-report', 'graph-run');
  const path = statePath();
  await expect(handTask({ id: 'ta-graph-run-thrown', text: 'report', completion: 'research-report',
    compositionRoot: root, statePath: path, live: true,
    graphRunner: async () => { throw new Error('invalid graph: 대상 research node 없음'); } }))
    .rejects.toThrow('graph run 실패: invalid graph: 대상 research node 없음');
  expect(readTaskCard('ta-graph-run-thrown', path)).toMatchObject({ status: 'launch-failed' });
  expect(readTaskCard('ta-graph-run-thrown', path)!.history.at(-1)).toMatchObject({ event: 'launch-failed', detail: expect.stringContaining('대상 research node 없음') });
});

test('tasks hand --completion research-report cli 배선은 graph-run 조합을 카드에 싣고 shadow는 발사하지 않는다', async () => {
  const root = compositionFixture('research-report', 'graph-run');
  const path = statePath();
  let launched = 0;
  const { lines, code } = await cli(['task', 'hand', '보고서', '--completion', 'research-report', '--json'], {
    taskStatePath: path, taskCompositionRoot: root,
    taskLauncher: (_args, _cwd, launchContext) => { launched++; return { runId: launchContext?.runId }; },
  });
  expect(code).toBe(0);
  expect(launched).toBe(0);
  const card = JSON.parse(lines[0]!).card as TaskCard;
  expect(card).toMatchObject({ status: 'handed', completion: 'research-report',
    composition: { file: 'graphs/work/research-report.yaml', version: 1 }, graphSelectedBy: 'completion', unitsResolved: true, missingUnits: [] });
  expect(readTaskCard(card.id, path)?.composition?.file).toBe('graphs/work/research-report.yaml');
  expect(card.history).toEqual([]);
});

async function cli(args: string[], deps: Parameters<typeof registerTasksCommands>[1]): Promise<{ lines: string[]; code: number | string | undefined }> {
  const lines: string[] = [];
  const program = new Command().name('elanous').exitOverride();
  registerTasksCommands(program, { registerSink: async () => true, ...deps, output: (line) => lines.push(line) });
  const previous = process.exitCode;
  process.exitCode = undefined;
  try {
    await program.parseAsync(['node', 'elanous', ...args]);
    return { lines, code: process.exitCode ?? 0 }; // unset exitCode is shell success
  } finally { process.exitCode = previous ?? 0; }
}

test('launched 카드 nextMove는 종료 run-status 원장을 반영하되 live 재판정 CLI를 제안하지 않는다', async () => {
  const runId = 'run-0199aaaa-bbbb-7ccc-8ddd-eeeeeeeeeeee';
  const dir = mkdtempSync(join(tmpdir(), 'task-hand-ledger-'));
  const ledgerPath = join(dir, `${runId}.jsonl`);
  const card: TaskCard = { id: 'ta-ended', text: 'done', createdAt: '2026-10-12T00:00:00Z', status: 'launched', history: [], runId,
    pr: { number: 19, url: 'https://github.com/o/r/pull/19' }, reviewRequests: [{ pr: 19, head: 'a'.repeat(40), at: '2026-10-12T00:01:00Z' }] };
  mkdirSync(dir, { recursive: true });
  writeFileSync(ledgerPath, JSON.stringify({ runId, event: 'run-status', data: { runStatus: 'succeeded' } }) + String.fromCharCode(10));
  const move = nextMoveFor(card, undefined, { ledgerDir: dir });
  expect(move).toEqual({ kind: 'wait', reason: '런 원장 종료 — succeeded · 그림자 재판정은 완료 훅이 기록' });
  expect(nextMoveFor({ ...card, pr: undefined }, undefined, { ledgerDir: dir })).toEqual({
    kind: 'wait', reason: '런 원장 종료 — succeeded · PR 없음',
  });
  expect(move.command).toBeUndefined();
});

test('closeTaskCard — failed 로 닫고 history 한 줄을 더한다 · 빈 사유는 던진다 · 이미 닫은 카드는 그대로(멱등)', () => {
  const card: TaskCard = { id: 'ta-c', text: 't', createdAt: '2026-10-11T00:00:00.000Z', status: 'launched', history: [{ at: '2026-10-11T00:00:00.000Z', event: 'launch' }] };
  const closed = closeTaskCard(card, { reason: ' 대체됨 ', by: 'OP', at: '2026-10-11T01:00:00.000Z' });
  expect(closed.status).toBe('failed');
  expect(closed.history).toEqual([card.history[0]!, { at: '2026-10-11T01:00:00.000Z', event: 'closed-by-hand', kind: 'closed-by-hand', detail: '대체됨', reason: '대체됨', by: 'OP' }]);
  expect(card.status).toBe('launched');
  expect(() => closeTaskCard(card, { reason: '  ', by: 'OP', at: 'x' })).toThrow();
  expect(closeTaskCard(closed, { reason: '또', by: 'TC', at: '2026-10-11T02:00:00.000Z' })).toBe(closed);
});

test('resolveHandText classifies paths with injected IO, trims only for metadata and rejects invalid files', () => {
  const cwd = '/some/working/directory';
  const carried = '대상 경로: a\n현재 계약: b';
  const seen: string[] = [];
  const deps = {
    cwd,
    stat: (path: string) => {
      seen.push(path);
      if (path.endsWith('/folder')) return { isFile: () => false, isDirectory: () => true };
      if (path.endsWith('/other.bin') || path.endsWith('/GOAL.MARKDOWN') || path.endsWith('/empty.txt') || path.endsWith('/unreadable.md') || path.endsWith('/vanished.md') || path.endsWith('/moved.md')) return { isFile: () => true, isDirectory: () => false };
      if (path.includes('/other.bin/')) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
      if (path.endsWith('/locked.md')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    },
    readFile: (path: string, encoding: 'utf8') => {
      expect(encoding).toBe('utf8');
      if (path.endsWith('/unreadable.md')) throw new Error('EACCES');
      if (path.endsWith('/vanished.md')) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      if (path.endsWith('/moved.md')) throw Object.assign(new Error('not a directory'), { code: 'ENOTDIR' });
      return path.endsWith('/empty.txt') ? ' \n  ' : `${carried}\n`;
    },
  };
  const inlined = resolveHandText('GOAL.MARKDOWN', deps);
  expect(inlined).toEqual({ kind: 'inlined', path: resolve(cwd, 'GOAL.MARKDOWN'), text: `${carried}\n`, chars: carried.length, sha256: createHash('sha256').update(carried).digest('hex') });
  expect(resolveHandText('other.bin', deps)).toMatchObject({ kind: 'inlined', path: resolve(cwd, 'other.bin') });
  expect(resolveHandText('missing.md', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'missing.md'), reason: '없다' });
  expect(resolveHandText('other.bin/goal.md', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'other.bin/goal.md'), reason: '없다' });
  expect(resolveHandText('vanished.md', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'vanished.md'), reason: '없다' });
  expect(resolveHandText('moved.md', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'moved.md'), reason: '없다' });
  expect(resolveHandText('locked.md', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'locked.md'), reason: '읽기 실패' });
  expect(resolveHandText('folder', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'folder'), reason: '디렉터리' });
  expect(resolveHandText('unreadable.md', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'unreadable.md'), reason: '읽기 실패' });
  expect(resolveHandText('empty.txt', deps)).toEqual({ kind: 'rejected', path: resolve(cwd, 'empty.txt'), reason: '비었다' });
  expect(resolveHandText('fix-login', deps)).toEqual({ kind: 'unchanged', text: 'fix-login' });
  expect(resolveHandText('보고서 정리해 줘', deps)).toEqual({ kind: 'unchanged', text: '보고서 정리해 줘' });
  expect(resolveHandText('first\nsecond.md', deps)).toEqual({ kind: 'unchanged', text: 'first\nsecond.md' });
  expect(seen).not.toContain(resolve(cwd, 'first\nsecond.md'));
});

test('Pod 카드 라벨 맥락은 원장 id 그대로이며 카드·원장·발사 명령은 변경하지 않는다', async () => {
  const path = statePath();
  const { card, move } = await handTask({ id: 'ta-20261009-abc123', text: 'ship it', statePath: path });
  const before = readFileSync(path, 'utf8');
  const snapshot = structuredClone(card);
  expect(TASK_CARD_LABEL).toBe('elanous.task-card');
  expect(taskCardLabelContext(card)).toEqual({ cardId: card.id, labels: { 'elanous.task-card': card.id } });
  expect(card).toEqual(snapshot);
  expect(readFileSync(path, 'utf8')).toBe(before);
  expect(JSON.parse(before).tasks[card.id]).toEqual(snapshot);
  expect(move.command).toEqual(['harness', 'say', '--substrate', 'pod', '--merge-by-host', 'ship it']);
});

test('대상 경로는 첫 줄에서 정규화해 카드·show에 남기고 도는 카드의 교집합만 찾는다', async () => {
  const path = statePath();
  const events: unknown[] = [];
  const off = debug.registerSink({ name: 'card-target-paths-test', emit: (rec) => {
    if (rec.category === 'task-agent.hand' && rec.event === 'target-paths') events.push(rec.data);
  } });
  let card: TaskCard;
  let unlabelled: TaskCard;
  try {
    card = (await handTask({ id: 'ta-target-paths-a', text: '대상 경로: src/b.ts · `src/a.ts` · src/a.ts · src/a:b.ts · /tmp/no.ts · ../outside.ts · C:/not-repo.ts\nship code', statePath: path })).card;
    unlabelled = (await handTask({ id: 'ta-target-paths-old', text: 'ship code without path label', statePath: path })).card;
  } finally { off(); }
  expect(card.targetPaths).toEqual(['src/a.ts', 'src/a:b.ts', 'src/b.ts']);
  expect(Object.hasOwn(unlabelled, 'targetPaths')).toBe(false);
  expect(readTaskCard(card.id, path)?.targetPaths).toEqual(['src/a.ts', 'src/a:b.ts', 'src/b.ts']);
  expect(events).toContainEqual(expect.objectContaining({ card: card.id, count: 3, labelMissing: false }));
  expect(events).toContainEqual(expect.objectContaining({ card: unlabelled.id, count: 0, labelMissing: true }));
  const liveA = { ...card, status: 'launched' as const, checklistId: 'CELL-A', runId: 'run-a', pr: 100 };
  const liveB = { ...card, id: 'ta-target-paths-b', status: 'launched' as const, checklistId: 'CELL-B', pr: { number: 101 } };
  expect(cardsTouchingPaths([liveA, liveB, { ...liveA, id: 'done', status: 'done' },
    { ...liveA, id: 'landed', postLand: { pr: 100, head: 'abc', at: 'now', outcome: 'complete', evidence: [], remaining: [] } },
    { ...unlabelled, status: 'launched' }], ['src/a.ts'])).toEqual([
    { card: liveA, checklistId: 'CELL-A', runId: 'run-a', pr: 100, paths: ['src/a.ts'] },
    { card: liveB, checklistId: 'CELL-B', pr: 101, paths: ['src/a.ts'] },
  ]);
  expect(cardsTouchingPaths([liveA, liveB], ['src/a:b.ts']).map((item) => item.card.id)).toEqual([liveA.id, liveB.id]);
  const shown = await cli(['task', 'show', card.id], { taskStatePath: path });
  expect(shown.lines).toContain('대상 경로: src/a.ts · src/a:b.ts · src/b.ts');
  const json = await cli(['task', 'show', card.id, '--json'], { taskStatePath: path });
  expect(JSON.parse(json.lines[0]!).card.targetPaths).toEqual(['src/a.ts', 'src/a:b.ts', 'src/b.ts']);
});

test('live handTask 는 카드 라벨 맥락을 기존 launcher 호출에 싣고 명령·cwd·런 연결을 보존한다', async () => {
  const path = statePath();
  const target = mkdtempSync(join(tmpdir(), 'task-hand-label-target-'));
  execFileSync('git', ['init', '-q', target]);
  const calls: Array<{ args: string[]; cwd?: string; context?: TaskLaunchContext }> = [];
  const result = await handTask({
    id: 'ta-20261009-label01', text: 'write report\n완료 경계 코드: src/task-agent/task-hand.ts 변경\n완료 경계 실물: code-pr 카드 발사\n완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts', completion: 'code-pr',
    project: { id: 'p1', target }, seat: 'TC', checklistId: 'CELL-1', live: true, statePath: path,
    launcher: (args, cwd, context) => { calls.push({ args, cwd, context }); return { runId: context!.runId }; },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.args).toEqual(['harness', 'say', '--seat', 'TC', '--substrate', 'pod', '--merge-by-host', result.card.text]);
  expect(calls[0]!.cwd).toBe(target);
  expect(calls[0]!.context).toMatchObject({
    substrate: 'pod', podGoal: result.card.text,
    cardLabelContext: { cardId: result.card.id, labels: { [TASK_CARD_LABEL]: result.card.id } },
    env: { ELANOUS_RUN_ID: calls[0]!.context!.runId, ELANOUS_TASK_CARD_ID: result.card.id, ELANOUS_POD_SLOT_ID: 'CELL-1', ELANOUS_POD_OWNER_KIND: 'seat', ELANOUS_POD_OWNER_ID: 'TC', ELANOUS_POD_DISTRIBUTOR_ENTRY: 'tasks-hand' },
  });
  expect(calls[0]!.context!.launchId).toStartWith('tl-');
  expect(result).toMatchObject({ mode: 'live', launched: true, cwd: target, move: { kind: 'launch', command: calls[0]!.args }, card: { status: 'launched', runId: calls[0]!.context!.runId, launchId: calls[0]!.context!.launchId } });
  expect(readTaskCard(result.card.id, path)).toEqual(result.card);
  expect(Object.hasOwn(result.card, 'cardLabelContext')).toBe(false);
});

test('Pod 카드 라벨 맥락은 유효하지 않은 id 를 변형·충돌시키지 않고 거부한다', () => {
  for (const id of ['other-1', 'ta-a b', 'ta-a/b', 'ta-a.', `ta-${'x'.repeat(61)}`]) {
    expect(() => taskCardLabelContext({ id })).toThrow('Pod 라벨에 쓸 수 없는 과제 카드 id');
  }
  expect(taskCardLabelContext({ id: `ta-${'x'.repeat(60)}` }).labels[TASK_CARD_LABEL]).toHaveLength(63);
});

test('shadow hand → 카드 1장 · 명령에 --merge-by-host · launcher 안 불림 · 기존 칸 보존', async () => {
  const path = statePath();
  writeFileSync(path, JSON.stringify({ landingDay: '2026-10-06', landingsToday: 2, failureCounts: { k: 1 } }));
  let launched = 0;
  const text = '대상 경로: src/task-agent/task-hand.ts\nfix the widget';
  const { lines, code } = await cli(['task', 'hand', text, '--seat', 'TC', '--checklist', 'CELL-1'], {
    taskStatePath: path,
    taskLauncher: (_args, _cwd, launchContext) => { launched++; return { runId: launchContext?.runId }; },
    releaseBoard: () => [{ level: 'task', id: 'CELL-1', title: 'fix the widget', status: 'open' }],
  });
  expect(code).toBeFalsy();
  expect(launched).toBe(0);
  expect(lines.join('\n')).toContain('--merge-by-host');
  expect(lines.join('\n')).toContain('--seat TC --substrate pod');
  const disk = JSON.parse(readFileSync(path, 'utf8'));
  expect(disk).toMatchObject({ landingDay: '2026-10-06', landingsToday: 2, failureCounts: { k: 1 } });
  const cards = Object.values(disk.tasks) as Array<Record<string, unknown>>;
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ text, seat: 'TC', checklistId: 'CELL-1', status: 'handed', history: [] });
  expect(String(cards[0]!.id)).toStartWith('ta-');
  expect(typeof cards[0]!.createdAt).toBe('string');
});

test('--live 는 주입한 launcher 를 한 번 부르고 카드를 launched 로', async () => {
  const path = statePath();
  const calls: string[][] = [];
  const text = liveGoal('ship it');
  const { lines } = await cli(['task', 'hand', text, '--live', '--json'], { taskStatePath: path, taskLauncher: (args, _cwd, launchContext) => { calls.push(args); return { runId: launchContext?.runId }; } });
  expect(calls).toEqual([['harness', 'say', '--substrate', 'pod', '--merge-by-host', text]]);
  const out = JSON.parse(lines[0]!);
  expect(Object.hasOwn(out, 'cwd')).toBe(false);
  expect(Object.hasOwn(out.card, 'project')).toBe(false);
  expect(Object.hasOwn(out.card, 'completion')).toBe(false);
  expect(out).toMatchObject({ mode: 'live', launched: true });
  expect(readTaskCard(out.card.id, path)?.status).toBe('launched');
});

test('tasks hand --live 완료 경계 누락은 경계를 초안하고 시험 우주 발사 거부를 카드에 남긴다', async () => {
  const path = statePath();
  const { lines, code } = await cli(['task', 'hand', 'ship it', '--live'], { taskStatePath: path });
  expect(code).toBe(1);
  expect(lines.join('\n')).toContain('실물 발사를 거부했다');
  const cards = Object.values(readTaskAgentState<{ tasks?: Record<string, TaskCard> }>(path).tasks ?? {});
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ status: 'launch-failed' });
  expect(cards[0]!.text).toContain('- 완료 경계 코드:');
  expect(cards[0]!.text).toContain('- 완료 경계 실물:');
  expect(cards[0]!.text).toContain('- 완료 경계 증거 명령: bun test');
});

test('live hand은 빠진 경계 행만 초안하고 명시 행을 보존하며 비-code-pr 실패를 유지한다', async () => {
  const boundaryLines = liveGoal('work').split('\n').slice(1);
  for (const [index, missingLabel] of ['완료 경계 코드', '완료 경계 실물', '완료 경계 증거 명령'].entries()) {
    const path = statePath();
    let launches = 0;
    const text = ['work', ...boundaryLines.filter((_, line) => line !== index)].join('\n');
    const result = await handTask({ id: `ta-live-partial-boundary-${index}`, text, live: true, preflightGoalDoneBoundary: true, statePath: path,
      launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } });
    expect(launches).toBe(1);
    expect(result.card.text).toContain(`${missingLabel}:`);
    expect(inspectGoalDoneBoundary(result.card.text).missing).toEqual([]);
    for (const line of boundaryLines.filter((_, line) => line !== index)) expect(result.card.text).toContain(line);
    expect(readTaskCard(result.card.id, path)?.text).toBe(result.card.text);
  }

  const path = statePath();
  const root = compositionFixture('artifact');
  let launches = 0;
  await expect(handTask({ id: 'ta-live-artifact-boundary', text: 'work', completion: 'artifact',
    compositionRoot: root, live: true, statePath: path, launcher: (_args, _cwd, launchContext) => { launches++; return { runId: launchContext?.runId }; } }))
    .rejects.toThrow('조합 실행기 없음');
  expect(launches).toBe(0);
  expect(readTaskCard('ta-live-artifact-boundary', path)).toMatchObject({ status: 'failed', completion: 'artifact',
    history: [{ event: 'composition-launcher-unavailable' }] });
});

test('task show <ta-id> 는 카드와 다음 수를 보이고 넥서스를 부르지 않는다', async () => {
  const path = statePath();
  const { card } = await handTask({ text: 'write the report', seat: 'MK', statePath: path });
  let fetched = 0;
  const { lines, code } = await cli(['task', 'show', card.id], {
    taskStatePath: path,
    baseUrl: 'http://127.0.0.1:1',
    fetch: (async () => { fetched++; return Response.json({}); }) as unknown as typeof fetch,
  });
  expect(code).toBeFalsy();
  expect(fetched).toBe(0);
  expect(lines[0]).toContain(card.id);
  expect(lines[0]).toContain('write the report');
  expect(lines[1]).toContain('신분 미기록 — 원장에 identity 없음 · 승인·선점은 기본 class=normal 로 읽는다'); // 기록 없는 카드에 기본값을 사실처럼 쓰지 않는다
  expect(lines[2]).toContain('Pod 라벨 elanous.task-card=');
  expect(lines[3]).toContain('다음 수: launch');
  expect(lines[3]).toContain(launchArgs(card).slice(0, 4).join(' '));
  const missing = await cli(['task', 'show', 'ta-nope'], { taskStatePath: path });
  expect(missing.code).toBe(1);
});

test('비git 보고서 대상은 절대 경로로 카드에 남지만 1판에서 발사하지 않는다', async () => {
  const target = mkdtempSync(join(tmpdir(), 'task-hand-project-'));
  const path = statePath();
  const taskCompositionRoot = compositionFixture('research-report');
  const args = ['task', 'hand', '보고서', '--project', 'p1', '--target', target, '--completion', 'research-report', '--json'];
  const shadow = await cli(args, { taskStatePath: path, taskCompositionRoot });
  expect(shadow.code).toBe(1);
  expect(shadow.lines[0]).toContain('조합 실행기 없음');
  const card = Object.values(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(path).tasks)[0]!;
  expect(card).toMatchObject({ completion: 'research-report', project: { id: 'p1', target },
    composition: { file: 'graphs/work/research-report.yaml', version: 1 }, status: 'failed' });
  const calls: Array<{ args: string[]; cwd?: string }> = [];
  const live = await cli([...args, '--live'], { taskStatePath: path, taskCompositionRoot, taskLauncher: (command, cwd) => { calls.push({ args: command, cwd }); } });
  expect(live.code).toBe(1);
  expect(calls).toEqual([]);
  const relativeTarget = relative(process.cwd(), target);
  const normalized = await cli(['task', 'hand', '보고서', '--project', 'p1', '--target', relativeTarget, '--completion', 'research-report', '--json'], { taskStatePath: path, taskCompositionRoot });
  expect(normalized.code).toBe(1);
  expect(Object.values(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(path).tasks).at(-1)?.project?.target).toBe(target);
});

test('비git code-pr 및 없는 디렉터리는 카드 기록 전에 거부한다', async () => {
  const target = mkdtempSync(join(tmpdir(), 'task-hand-project-'));
  const path = statePath();
  const denied = await cli(['task', 'hand', '보고서', '--project', 'p1', '--target', target, '--completion', 'code-pr', '--json'], { taskStatePath: path });
  expect(denied.code).toBe(1);
  expect(denied.lines).toEqual([`코드 종결은 git 대상이 필요 — --completion 을 고르거나 git init: ${target}`]);
  // completion 생략 = code-pr — 비git 대상이면 같은 거부(PR 병합을 영영 기다리는 카드를 만들지 않는다).
  const implicit = await cli(['task', 'hand', '보고서', '--project', 'p1', '--target', target], { taskStatePath: path });
  expect(implicit.code).toBe(1);
  expect(implicit.lines.join('\n')).toContain('git');
  const missing = await cli(['task', 'hand', '보고서', '--project', 'p1', '--target', join(target, 'absent'), '--completion', 'research-report', '--json'], { taskStatePath: path });
  expect(missing.code).toBe(1);
  expect(missing.lines.join('\n')).toContain('대상 디렉터리가 없습니다');
  expect(readTaskAgentState(path)).toEqual({});
});

test('프로젝트 handed 관측은 id 와 git 여부를 남긴다', async () => {
  const target = mkdtempSync(join(tmpdir(), 'task-hand-project-'));
  execFileSync('git', ['init', '-q', target]);
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'task-project-capture', emit: (rec) => { if (rec.category === 'task-agent') events.push(rec); } });
  try {
    await handTask({ text: '보고서', project: { id: 'p1', target }, completion: 'code-pr', statePath: statePath() });
    expect(events.find((entry) => entry.event === 'handed')?.data).toMatchObject({ projectId: 'p1', targetIsGit: true });
  } finally { off(); }
});

test('빈 과제는 거부한다', async () => {
  await expect(handTask({ text: '  ', statePath: statePath() })).rejects.toThrow();
});

test('손상된 상태 파일 → task hand 는 실패하고 파일을 덮어쓰지 않는다 (ENOENT 만 빈 상태)', async () => {
  for (const corrupted of ['{"failureCounts": {"k": 3}, "tasks": {', '[1,2]', 'null']) {
    const path = statePath();
    writeFileSync(path, corrupted);
    let launched = 0;
    const { lines, code } = await cli(['task', 'hand', 'fix it', '--live'], { taskStatePath: path, taskLauncher: (_args, _cwd, launchContext) => { launched++; return { runId: launchContext?.runId }; } });
    expect(code).toBe(1);
    expect(launched).toBe(0);
    expect(lines.join('\n')).toContain('덮어쓰지 않고 멈춘다');
    expect(readFileSync(path, 'utf8')).toBe(corrupted);
    expect(() => readTaskAgentState(path)).toThrow(TaskAgentStateError);
    const show = await cli(['task', 'show', 'ta-x'], { taskStatePath: path });
    expect(show.code).toBe(1);
  }
  expect(readTaskAgentState(join(mkdtempSync(join(tmpdir(), 'task-hand-')), 'missing.json'))).toEqual({});
});

function fakeSpawn(behavior: 'spawn' | 'error' | 'silent', pid?: number): DetachedSpawn & { unrefs: number } {
  const fake = Object.assign(((_command: string, _args: string[]) => {
    const child = Object.assign(new EventEmitter(), { pid, unref: () => { fake.unrefs++; } });
    queueMicrotask(() => {
      if (behavior === 'spawn') child.emit('spawn');
      if (behavior === 'error') child.emit('error', Object.assign(new Error('spawn /nope ENOENT'), { code: 'ENOENT' }));
    });
    return child;
  }) as unknown as DetachedSpawn, { unrefs: 0 });
  return fake;
}

test('발사기: spawn 이벤트면 성공 · error 면 던진다 · 둘 다 없고 pid 없으면 시간 초과', async () => {
  const ok = fakeSpawn('spawn', 42);
  await spawnDetachedConfirmed(ok, 'node', ['x']);
  expect(ok.unrefs).toBe(1);
  await expect(spawnDetachedConfirmed(fakeSpawn('error'), 'node', ['x'])).rejects.toThrow('ENOENT');
  await expect(spawnDetachedConfirmed(fakeSpawn('silent'), 'node', ['x'], 20)).rejects.toThrow('시간 초과');
  await spawnDetachedConfirmed(fakeSpawn('silent', 7), 'node', ['x'], 20);
});

test('--live 발사 error → 카드 launch-failed(사유) · exit 1 · launched 아님', async () => {
  const path = statePath();
  const text = liveGoal('ship it');
  const { lines, code } = await cli(['task', 'hand', text, '--live'], {
    taskStatePath: path,
    taskLauncher: (args) => spawnDetachedConfirmed(fakeSpawn('error'), 'node', args),
  });
  expect(code).toBe(1);
  expect(lines.join('\n')).toContain('launch-failed');
  const cards = Object.values(JSON.parse(readFileSync(path, 'utf8')).tasks) as Array<{ status: string; history: Array<{ event: string; detail?: string }> }>;
  expect(cards).toHaveLength(1);
  expect(cards[0]!.status).toBe('launch-failed');
  expect(cards[0]!.history[0]).toMatchObject({ event: 'launch-failed' });
  expect(cards[0]!.history[0]!.detail).toContain('ENOENT');
});

test('TASK-AGENT 관측 — hand·show 는 task-agent 싱크를 등록하고 그 싱크가 handed 를 받는다', async () => {
  const path = statePath();
  const surfaces: string[] = [];
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const offs: Array<() => void> = [];
  // 실 logs.db 대신 같은 자리(debug.registerSink)에 붙는 포획 싱크를 주입한다.
  const registerSink = async (surface: string) => {
    surfaces.push(surface);
    offs.push(debug.registerSink({ name: 'task-agent-capture', emit: (rec) => { if (rec.category === 'task-agent') events.push(rec); } }));
    return true;
  };
  try {
    const { lines } = await cli(['task', 'hand', 'observe me', '--seat', 'OP', '--json'], { taskStatePath: path, registerSink });
    const id = JSON.parse(lines[0]!).card.id as string;
    expect(surfaces).toEqual(['task-agent']);
    expect(events.map((e) => e.event)).toEqual(['handed']);
    expect(events[0]!.data).toMatchObject({ taskId: id, seat: 'OP', mode: 'shadow', projectId: null, targetIsGit: null });
    await cli(['task', 'show', id], { taskStatePath: path, registerSink });
    expect(surfaces).toEqual(['task-agent', 'task-agent']);
  } finally { for (const off of offs) off(); }
});

test('TASK-AGENT 관측 — 싱크 등록이 실패해도 과제 넘기기는 돈다(fail-open)', async () => {
  const path = statePath();
  const { lines, code } = await cli(['task', 'hand', 'still works', '--json'], { taskStatePath: path, registerSink: async () => { throw new Error('sink down'); } });
  expect(code).toBeFalsy();
  expect(readTaskCard(JSON.parse(lines[0]!).card.id, path)?.status).toBe('handed');
});

test('--completion <kind> 는 카드에 종결 종류를 싣고 모르는 값은 exit 1 · 안 주면 카드에 칸이 없다 (§A4b③)', async () => {
  const path = statePath();
  const { lines, code } = await cli(['task', 'hand', 'x', '--completion', 'artifact', '--json'], { taskStatePath: path, taskCompositionRoot: compositionFixture('artifact') });
  expect(code).toBe(1);
  expect(lines[0]).toContain('조합 실행기 없음');
  expect(Object.values(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(path).tasks)[0]?.completion).toBe('artifact');
  const plain = await cli(['task', 'hand', 'y', '--json'], { taskStatePath: path });
  expect('completion' in JSON.parse(plain.lines[0]!).card).toBe(false);
  const previous = process.exitCode;
  let thrown: unknown;
  try { await cli(['task', 'hand', 'z', '--completion', 'bogus'], { taskStatePath: path }); } catch (error) { thrown = error; } finally { process.exitCode = previous ?? 0; }
  expect((thrown as { exitCode?: number })?.exitCode).toBe(1);
  expect(Object.keys(readTaskAgentState<{ tasks: Record<string, unknown> }>(path).tasks)).toHaveLength(2);
  await expect(handTask({ text: 'w', completion: 'bogus' as never, statePath: path })).rejects.toThrow('종결 종류');
  const mission = await cli(['task', 'hand', '--mission', '- a\n- b', '--completion', 'artifact'], { taskStatePath: path });
  expect(mission.code).toBe(1);
});

test('TA-LIVE-LAND-2: task hand --ta-land --live writes card taLand and marks the tasks-hand admission entry', async () => {
  const path = statePath();
  writeTaskCards(path, []);
  const text = liveGoal('ship it');
  const calls: Array<{ args: string[]; context?: TaskLaunchContext }> = [];
  const { lines, code } = await cli(['task', 'hand', text, '--ta-land', '--ta-land-max', '1', '--live'], {
    taskStatePath: path,
    taskLauncher: (args, _cwd, context) => { calls.push({ args, context }); return { runId: context!.runId }; },
  });
  expect(code).toBe(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.args).toEqual(['harness', 'say', '--substrate', 'pod', '--merge-by-host', text]);
  const cards = Object.values(readTaskAgentState<{ tasks: Record<string, { id: string; taLand?: boolean; runId?: string }> }>(path).tasks);
  expect(calls[0]!.context!.env).toEqual({ ELANOUS_RUN_ID: calls[0]!.context!.runId, ELANOUS_TASK_CARD_ID: cards[0]!.id, ELANOUS_TASK_STATE_PATH: path, ELANOUS_POD_DISTRIBUTOR_ENTRY: 'tasks-hand', ELANOUS_TA_LAND: '1' });
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({ taLand: true, runId: calls[0]!.context!.runId });
  expect(lines.join('\n')).toContain('ELANOUS_TA_LAND=1');
});

test('TA-LIVE-LAND-2: without --ta-land the card has no taLand but keeps the tasks-hand admission entry', async () => {
  const path = statePath();
  const calls: Array<{ context?: TaskLaunchContext }> = [];
  const { code } = await cli(['task', 'hand', liveGoal('ship it'), '--live'], {
    taskStatePath: path,
    taskLauncher: (_args, _cwd, context) => { calls.push({ context }); return { runId: context!.runId }; },
  });
  expect(code).toBe(0);
  const cards = Object.values(readTaskAgentState<{ tasks: Record<string, { id: string; taLand?: boolean }> }>(path).tasks);
  expect(calls[0]!.context!.env).toEqual({ ELANOUS_RUN_ID: calls[0]!.context!.runId, ELANOUS_TASK_CARD_ID: cards[0]!.id, ELANOUS_TASK_STATE_PATH: path, ELANOUS_POD_DISTRIBUTOR_ENTRY: 'tasks-hand' });
  expect(Object.hasOwn(cards[0]!, 'taLand')).toBe(false);
});

test('TA-LIVE-LAND-2: --ta-land is refused with --mission (pieces keep today\'s launch)', async () => {
  const { lines, code } = await cli(['task', 'hand', '--mission', '- a\n- b', '--ta-land'], { taskStatePath: statePath() });
  expect(code).toBe(1);
  expect(lines.join('\n')).toContain('--ta-land');
});

test('TASKS-HAND-CHILD-LLM: without --child-llm the live command and card contain no child-LLM additions', async () => {
  const path = statePath();
  const text = liveGoal('ship it');
  const calls: string[][] = [];
  const { lines, code } = await cli(['task', 'hand', text, '--seat', 'UX', '--live', '--json'], {
    taskStatePath: path,
    taskLauncher: (args, _cwd, context) => { calls.push(args); return { runId: context!.runId }; },
  });
  expect(code).toBe(0);
  expect(calls).toEqual([['harness', 'say', '--seat', 'UX', '--substrate', 'pod', '--merge-by-host', text]]);
  const card = JSON.parse(lines[0]!).card as TaskCard;
  expect(Object.hasOwn(card, 'childLlm')).toBe(false);
  // 저장된 카드 직렬화에서 childLlm 필드·인자·관측이 빠져 있는지 확인한다(동적 id·시각·런 id 만 정규화).
  const stored = JSON.parse(readFileSync(path, 'utf8')).tasks[card.id] as TaskCard;
  const normalized = JSON.stringify(stored)
    .replaceAll(card.id, '<ID>').replaceAll(stored.runId!, '<RUN>').replaceAll(stored.launchId!, '<LAUNCH>')
    .replaceAll(stored.createdAt, '<T>').replaceAll(stored.history[0]!.at, '<T>');
  expect(normalized).toBe(JSON.stringify({
    id: '<ID>', text, seat: 'UX', composition: { file: 'graphs/work/code-pr.yaml', version: 2 }, graphSelectedBy: 'completion', unitsResolved: true, missingUnits: [], createdAt: '<T>', status: 'launched', history: [
      { at: '<T>', event: 'launch', detail: `harness say --seat UX --substrate pod --merge-by-host ${text}` },
      { at: '<T>', event: 'run-bound', detail: '<RUN>', runId: '<RUN>' },
    ], compositionRun: { graphId: 'work-code-pr', runId: 'code-pr-<RUN>', status: 'done', exit: 'launched' }, runId: '<RUN>', launchId: '<LAUNCH>',
  }));
  expect(launchArgs({ text: 'x' })).toEqual(['harness', 'say', '--substrate', 'pod', '--merge-by-host', 'x']);
});

test('TASKS-HAND-CHILD-LLM: --child-llm grok/grok-4.7 passes --child-llm-provider/--child-llm-model, records card ⊕ observation', async () => {
  const path = statePath();
  const text = liveGoal('ship it');
  const calls: string[][] = [];
  let planningEnv: string | undefined;
  const events: Array<{ event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'child-llm-capture', emit: (rec) => { if (rec.category === 'task-agent') events.push(rec); } });
  try {
    const { lines, code } = await cli(['task', 'hand', text, '--child-llm', 'grok/grok-4.7', '--child-llm-effort', 'high', '--live', '--json'], {
      taskStatePath: path,
      taskLauncher: (args, _cwd, context) => { calls.push(args); planningEnv = context!.env.ELANOUS_ROLE_LLM_PLANNING; return { runId: context!.runId }; },
    });
    expect(code).toBe(0);
    const planningPin = 'planning={"provider":"grok","model":"grok-4.7"}';
    expect(calls).toEqual([['harness', 'say', '--substrate', 'pod', '--merge-by-host', '--child-llm-provider', 'grok', '--child-llm-model', 'grok-4.7', '--child-llm-effort', 'high', text]]);
    expect(planningEnv).toBe(JSON.stringify({ provider: 'grok', model: 'grok-4.7' }));
    const id = JSON.parse(lines[0]!).card.id as string;
    expect(readTaskCard(id, path)?.childLlm).toEqual({ provider: 'grok', model: 'grok-4.7', effort: 'high' });
    expect(readTaskCard(id, path)?.parentRoleLlm).toContain(planningPin);
    expect(events.find((e) => e.event === 'child-llm')?.data).toMatchObject({ taskId: id, input: 'grok/grok-4.7', provider: 'grok', model: 'grok-4.7', effort: 'high', mode: 'live' });
  } finally { off(); }
});

test('PARENT-CHILD-MODEL-RESELECT: a later mission child leaves stopped grok for the next usable policy provider', async () => {
  const path = statePath();
  const calls: Array<{ args: string[]; provider?: string }> = [];
  const { card } = await handTask({ id: 'ta-child-model-reselect', text: liveGoal('ship the next piece'),
    mission: 'mission-budget', childLlm: 'grok/grok-4.7', live: true, statePath: path,
    prelaunchInspector: () => ({ reason: 'test' }),
    childBudgetInputs: () => ({
      preference: { mode: 'auto', chain: [{ provider: 'grok' }, { provider: 'openai-codex', model: 'gpt-6-sol' }],
        budgetGate: { minHeadroomPercent: 15, onShortfall: 'next-provider' }, source: { mode: 'explicit', chain: 'config' } },
      codexCandidates: [{ name: 'team', usedPercent: 30 }], grokUsedPercent: 84,
      maxUsedPercent: { grok: 48, 'openai-codex': 95 },
    }),
    launcher: (args, _cwd, context) => { calls.push({ args, provider: context?.effectiveChildProvider }); return { runId: context!.runId }; },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]?.args).toContain('openai-codex');
  expect(calls[0]?.args).toContain('gpt-6-sol');
  expect(calls[0]?.provider).toBe('openai-codex');
  expect(card.childLlm).toEqual({ provider: 'openai-codex', model: 'gpt-6-sol' });
  expect(card.history.some((event) => event.event === 'child-model-reselected')).toBe(true);
});

test('PARENT-CHILD-MODEL-RESELECT: a configured GLM alternative launches when Codex is also exhausted', async () => {
  const path = statePath();
  const calls: string[][] = [];
  const { card } = await handTask({ id: 'ta-child-model-glm', text: liveGoal('ship with GLM'),
    mission: 'mission-budget', childLlm: 'grok/grok-4.7', live: true, statePath: path,
    prelaunchInspector: () => ({ reason: 'test' }),
    childBudgetInputs: () => ({
      preference: { mode: 'auto', chain: [{ provider: 'grok' }, { provider: 'openai-codex' },
        { provider: 'glm', model: 'glm-5.3' }], budgetGate: { minHeadroomPercent: 15, onShortfall: 'next-provider' },
        source: { mode: 'explicit', chain: 'config' } },
      codexCandidates: [{ name: 'team', usedPercent: 100 }], grokUsedPercent: 84,
      maxUsedPercent: { grok: 48, 'openai-codex': 95 },
    }),
    launcher: (args, _cwd, context) => { calls.push(args); return { runId: context!.runId }; },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('glm');
  expect(calls[0]).toContain('glm-5.3');
  expect(card.childLlm).toEqual({ provider: 'glm', model: 'glm-5.3' });
});

test('TA-PARENT-ROLE-LLM: task hand passes pinned credit GLM parent roles through the live launch and card', async () => {
  const path = statePath();
  const text = liveGoal('repair tonight no-candidate');
  const pin = 'audit={"provider":"openrouter","model":"openrouter/z-ai/glm-5.3"}';
  let launch: { args: string[]; env: Record<string, string> } | undefined;
  const result = await cli(['task', 'hand', text, '--child-llm', 'openrouter/z-ai/glm-5.3', '--role-llm', pin, '--live', '--json'], {
    taskStatePath: path,
    taskLauncher: (args, _cwd, context) => { launch = { args, env: context!.env }; return { runId: context!.runId }; },
  });
  expect(result.code).toBe(0);
  expect(launch?.args).toContain('--child-llm-provider');
  expect(JSON.parse(launch!.env.ELANOUS_ROLE_LLM_AUDIT!)).toEqual({ provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3' });
  const card = readTaskCard(JSON.parse(result.lines[0]!).card.id, path)!;
  expect(card.parentRoleLlm).toEqual([pin, 'planning={"provider":"openrouter","model":"openrouter/z-ai/glm-5.3"}']);
});

test('PLANNING-FOLLOWS-CHILD-LLM: explicit planning pin overrides child inheritance on first launch', async () => {
  const path = statePath();
  const pin = 'planning={"provider":"openrouter","model":"openrouter/z-ai/glm-5.3"}';
  let launch: { args: string[]; env: Record<string, string> } | undefined;
  const { lines, code } = await cli(['task', 'hand', liveGoal('planning override'), '--child-llm', 'openai-codex/gpt-6-luna', '--role-llm', pin, '--live', '--json'], {
    taskStatePath: path,
    taskLauncher: (args, _cwd, context) => { launch = { args, env: context!.env }; return { runId: context!.runId }; },
  });
  expect(code).toBe(0);
  expect(launch?.args).not.toContain('--role-llm');
  expect(JSON.parse(launch!.env.ELANOUS_ROLE_LLM_PLANNING!)).toEqual({ provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3' });
  expect(readTaskCard(JSON.parse(lines[0]!).card.id, path)?.parentRoleLlm).toEqual([pin]);
});

test('TA-PARENT-ROLE-LLM: default launcher includes the parent pin in the spawned process environment', async () => {
  const pin = '{"provider":"openrouter","model":"openrouter/z-ai/glm-5.3"}';
  let spawnedEnv: NodeJS.ProcessEnv | undefined;
  const emitSpawn = fakeSpawn('spawn', 4001);
  const spawn = ((_command: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
    spawnedEnv = options.env;
    return emitSpawn(_command, _args, options as never);
  }) as DetachedSpawn;
  await defaultTaskLauncher(['harness', 'say', 'goal'], undefined,
    { runId: 'run-parent-role-glm', launchId: 'tl-parent-role-glm', env: { ELANOUS_RUN_ID: 'run-parent-role-glm', ELANOUS_ROLE_LLM_AUDIT: pin } },
    { parentHost: null, spawn, earlyExitWindowMs: 0 });
  expect(spawnedEnv?.ELANOUS_ROLE_LLM_AUDIT).toBe(pin);
  expect(spawnedEnv?.ELANOUS_RUN_ID).toBe('run-parent-role-glm');
});

test('TA-PARENT-ROLE-LLM: remote parent script preserves the role pin without changing host config', () => {
  const pin = '{"provider":"openrouter","model":"openrouter/z-ai/glm-5.3"}';
  const script = remoteLaunchScript({ host: 'msb1', cwd: '/srv/elanous' }, ['harness', 'say', '--merge-by-host', 'goal'],
    { ELANOUS_RUN_ID: 'run-parent-role-glm', ELANOUS_ROLE_LLM_AUDIT: pin });
  expect(script).toContain(`ELANOUS_ROLE_LLM_AUDIT='${pin}'`);
  expect(script).toContain('ELANOUS_STATE_DIR="$HOME"/.elanous');
  expect(script).toContain('--no-auto-merge');
});

test('tasks hand --tier persists dispatch difficulty without changing the launch model', async () => {
  const path = statePath();
  const { lines, code } = await cli(['task', 'hand', 'ship it', '--tier', '특', '--json'], { taskStatePath: path });
  expect(code).toBe(0);
  const card = JSON.parse(lines[0]!).card as TaskCard;
  expect(card.tier).toBe('특');
  expect(readTaskCard(card.id, path)?.tier).toBe('특');
  await expect(cli(['task', 'hand', 'ship it', '--tier', '최상', '--json'], { taskStatePath: path })).rejects.toThrow('invalid');
  const missionEffort = await cli(['task', 'hand', '--mission', '- a\n- b', '--child-llm-effort', 'high'], { taskStatePath: path });
  expect(missionEffort.code).toBe(1);
  expect(missionEffort.lines.join('\n')).toContain('과제 한 줄에만 준다');
});

test('TASKS-HAND-CHILD-LLM: split on the first / only · openrouter keeps the full id as model', () => {
  expect(parseChildLlm('grok/grok-4.7')).toEqual({ provider: 'grok', model: 'grok-4.7' });
  expect(parseChildLlm('local/qwen/qwen3-coder')).toEqual({ provider: 'local', model: 'qwen/qwen3-coder' });
  expect(parseChildLlm('openrouter/z-ai/glm-5.3')).toEqual({ provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3' });
  expect(parseChildLlm('openrouter/openrouter/z-ai/glm-5.3')).toEqual({ provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3' });
  expect(parseChildLlm('openrouter/z-ai/glm-5.3', 'medium')).toEqual({ provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3', effort: 'medium' });
  expect(() => parseChildLlm('openrouter/z-ai/glm-5.3', 'high')).toThrow(/high.*openrouter\/z-ai\/glm-5\.3.*medium/);
  expect(launchArgs({ text: 'x', childLlm: parseChildLlm('openrouter/z-ai/glm-5.3') }))
    .toEqual(['harness', 'say', '--substrate', 'pod', '--merge-by-host', '--child-llm-provider', 'openrouter', '--child-llm-model', 'openrouter/z-ai/glm-5.3', 'x']);
});

test('TASKS-HAND-CHILD-LLM: bad values are rejected and nothing is launched or written', async () => {
  for (const bad of ['grok', '/grok-4.7', 'grok/', '/', '', 'grok/ grok-4.7', ' grok/grok-4.7 ', 'grok/grok-4.7\n', 'grok/grok\u00074.7']) expect(() => parseChildLlm(bad)).toThrow('--child-llm');
  for (const bad of ['', ' high', 'high\n']) expect(() => parseChildLlm('grok/grok-4.7', bad)).toThrow('--child-llm-effort');
  const path = statePath();
  const calls: string[][] = [];
  const launcher = (args: string[], _cwd?: string, launchContext?: { runId: string }) => { calls.push(args); return { runId: launchContext?.runId }; };
  for (const args of [['--child-llm', 'grok'], ['--child-llm', 'grok/'], ['--child-llm-effort', 'high'], ['--child-llm', 'grok/grok-4.7', '--child-llm-effort', ' '], ['--child-llm', 'openrouter/z-ai/glm-5.3', '--child-llm-effort', 'high']]) {
    const { lines, code } = await cli(['task', 'hand', 'ship it', ...args, '--live'], { taskStatePath: path, taskLauncher: launcher });
    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('--child-llm');
  }
  expect(calls).toHaveLength(0);
  expect(readTaskAgentState<{ tasks?: Record<string, unknown> }>(path).tasks ?? {}).toEqual({});
  for (const extra of [['--child-llm', 'grok/grok-4.7'], ['--child-llm-effort', 'high']]) {
    const mission = await cli(['task', 'hand', '--mission', '- a\n- b', ...extra, '--live'], { taskStatePath: path, taskLauncher: launcher });
    expect(mission.code).toBe(1);
    expect(mission.lines.join('\n')).toContain('--child-llm');
  }
  expect(calls).toHaveLength(0);
  expect(readTaskAgentState<{ tasks?: Record<string, unknown> }>(path).tasks ?? {}).toEqual({});
});

test('TASKS-HAND-CHILD-LLM: --goal-file style path text ⊕ --child-llm coexist — file body inlined, card childLlm, flags before the body', async () => {
  const path = statePath();
  const goal = join(mkdtempSync(join(tmpdir(), 'task-hand-goal-')), 'GOAL-x.md');
  writeFileSync(goal, `# 골\n${liveGoal('본문 한 줄')}\n`);
  const calls: string[][] = [];
  const { lines, code } = await cli(['task', 'hand', goal, '--child-llm', 'openrouter/z-ai/glm-5.3', '--live', '--json'], {
    taskStatePath: path,
    taskLauncher: (args, _cwd, context) => { calls.push(args); return { runId: context!.runId }; },
  });
  expect(code).toBe(0);
  expect(calls).toEqual([['harness', 'say', '--substrate', 'pod', '--merge-by-host', '--child-llm-provider', 'openrouter', '--child-llm-model', 'openrouter/z-ai/glm-5.3', readFileSync(goal, 'utf8').trim()]]);
  const card = readTaskCard(JSON.parse(lines[0]!).card.id, path)!;
  expect(card.text).toContain('본문 한 줄');
  expect(card.childLlm).toEqual({ provider: 'openrouter', model: 'openrouter/z-ai/glm-5.3' });
});

test('run identity: P0 칸 손 발사가 identity class=critical·care=special·protect 로 태어난다', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-p0', text: 'P0 칸 손 발사', checklistId: 'RUN-IDENTITY-TAGS',
    checklistCell: () => ({ title: '런 신분 태그 칸', priority: 'P0', version: '0.2.32' }), statePath: path });
  expect(card.identity?.class).toBe('critical');
  expect(card.identity?.care).toBe('special');
  expect(card.identity?.rights).toBeUndefined(); // RUN-IDENTITY-RIGHTS: 권한 근거 없는 출생은 rights 를 기록하지 않는다(«미기록»)
  expect(card.identity?.protect).toBe(true);
  expect(card.identity?.origin).toEqual({ checklistId: 'RUN-IDENTITY-TAGS', version: '0.2.32', launcher: 'hand' });
  expect(readTaskCard('ta-run-id-p0', path)?.identity).toEqual(card.identity); // 카드 상태 파일 = 원장 정본
  expect(runPriorityClass(card.identity)).toBe('critical'); // GATE-PRIORITY «run priority» 흡수
});

test('run identity: --tag class=gate 가 출생 신분을 덮는다', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-tag', text: '태그 덮기', checklistId: 'CELL-TAG-1',
    checklistCell: () => ({ title: '칸', priority: 'P0' }), tags: ['class=gate'], statePath: path });
  expect(card.identity?.class).toBe('gate');
  expect(card.identity?.care).toBe('special'); // 덮지 않은 칸은 출생값 그대로다.
  expect(card.identity?.protect).toBe(true);
  expect(readTaskCard('ta-run-id-tag', path)?.identity?.class).toBe('gate');
});

test('run identity: 목록 밖 값·모르는 칸은 카드를 적기 전에 거부한다', async () => {
  expect(() => parseRunIdentityTag('class=bogus')).toThrow('gate|landing|critical|normal|idle');
  expect(() => parseRunIdentityTag('priority=P0')).toThrow('class|care|rights|protect');
  expect(() => parseRunIdentityTag('protect=yes')).toThrow('true|false');
  const path = statePath();
  await expect(handTask({ text: '거부', checklistId: 'CELL-TAG-2', tags: ['class=bogus'], statePath: path }))
    .rejects.toThrow('gate|landing|critical|normal|idle');
});

test('run identity: 칸을 못 찾으면 신분을 «모른다»로 비운다 — 기본 normal 을 사실처럼 적지 않는다', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-plain', text: '기본 신분', checklistId: 'UNKNOWN-CELL-ID', checklistCell: () => undefined, statePath: path });
  expect(card.identity).toBeUndefined();
  expect(readTaskCard('ta-run-id-plain', path)?.identity).toBeUndefined();
  expect(launchArgs(card).includes('--run-priority')).toBe(false);
  // 명시 태그가 있으면 그 태그가 신분의 근거다.
  const tagged = await handTask({ id: 'ta-run-id-plain-tag', text: '태그만', checklistId: 'UNKNOWN-CELL-ID', checklistCell: () => undefined, tags: ['class=landing'], statePath: path });
  expect(tagged.card.identity?.class).toBe('landing');
});

test('RUN-IDENTITY-TAGS: 판 지정 출생 카드가 신분이 없어도 판을 보존하고 실제 tasks tag 가 그 판에서 재조회한다', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-run-identity-version-'));
  setElanousConfigDir(config);
  try {
    const version = checklistDevVersion();
    const checklistId = 'RUN-ID-VERSIONED-BIRTH';
    addItem(version, { id: checklistId, title: '판 지정 출생 칸', priority: 'P0' });
    const path = statePath();
    const { card } = await handTask({ id: 'ta-versioned-birth', text: '판 지정 카드', checklistId,
      checklistVersion: version, checklistCell: () => undefined, statePath: path });
    expect(card.identity).toBeUndefined();
    expect(readTaskCard(card.id, path)?.checklistVersion).toBe(version);

    const tag = await cli(['task', 'tag', card.id, 'rights=m', '--by', 'OP'], { taskStatePath: path });
    expect(tag.code ?? 0).toBe(0);
    expect(readTaskCard(card.id, path)?.identity).toEqual({ class: 'critical', care: 'special', rights: 'm', protect: true,
      origin: { checklistId, version } });
  } finally { resetElanousConfigDir(); }
});

test('RUN-IDENTITY-TAGS CLI: tasks hand --tag · tasks tag · tasks show 실명령 — 신분·감사 줄·Pod 라벨이 원장과 화면에 남는다', async () => {
  const path = statePath();
  // ① tasks hand --tag — 출생 신분을 덮는다(registerTasksCommands 실명령 경로).
  const hand = await cli(['task', 'hand', '게이트 승격 손', '--tag', 'class=landing', '--tag', 'protect=true', '--json'], { taskStatePath: path });
  expect(hand.code).toBe(0);
  const handed = JSON.parse(hand.lines[0]!).card as TaskCard;
  expect(handed.identity?.class).toBe('landing');
  expect(readTaskCard(handed.id, path)?.identity?.class).toBe('landing'); // 카드 상태 파일 = 원장 정본
  // ② tasks tag — history 에 감사 줄 run-tag-change {from, to, by, reason} 가 남는다(실명령 경로).
  const tag = await cli(['task', 'tag', handed.id, 'class=gate', '--by', 'OP', '--reason', '게이트 칸으로 승격'], { taskStatePath: path });
  expect(tag.code).toBe(0);
  expect(tag.lines.some((line) => line === `${handed.id}\tclass=gate`)).toBe(true);
  // 칸 없는 손 — 확인된 칸은 명시 태그뿐이다(덮지 않은 칸은 «미기록»).
  expect(tag.lines.some((line) => line === '신분 class=gate · care=미기록 · rights=미기록 · protect=true — 출생 hand')).toBe(true);
  const stored = readTaskCard(handed.id, path)!; // 카드 상태 파일 = 원장 정본 — 같이 바뀐다.
  expect(stored.identity?.class).toBe('gate');
  expect(stored.identity?.protect).toBe(true);
  const audits = stored.history.filter((item) => item.event === RUN_TAG_CHANGE_EVENT);
  expect(audits.length).toBe(1);
  expect(audits[0]?.from).toBe('landing');
  expect(audits[0]?.to).toBe('gate');
  expect(audits[0]?.by).toBe('OP');
  expect(audits[0]?.reason).toBe('게이트 칸으로 승격');
  expect(audits[0]?.detail).toBe('class landing→gate');
  // ③ tasks show — 신분 한 줄 · Pod 라벨 렌더(원장 정본 2줄 · 화면 출력).
  const show = await cli(['task', 'show', handed.id], { taskStatePath: path });
  expect(show.code).toBe(0);
  expect(show.lines).toContain('신분 class=gate · care=미기록 · rights=미기록 · protect=true — 출생 hand');
  expect(show.lines).toContain(`Pod 라벨 ${TASK_CARD_LABEL}=${handed.id} (신분 값은 Pod 라벨 미탑재 — RUN-IDENTITY-ADMIT)`); // 경계를 화면이 밝힌다
});

test('RUN-IDENTITY 승인·선점: 신분 계급이 발사 인자 --run-priority 로 흘러 대기열 줄 우선순위가 된다', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-prio', text: '비상 칸 손', checklistId: 'CELL-TAG-7', checklistCell: () => ({ title: '칸', priority: 'P0' }), statePath: path });
  expect(card.identity?.class).toBe('critical');
  expect(launchArgs(card)).toEqual(expect.arrayContaining(['--run-priority', '150'])); // 비상 신분 → 칸 러브릭보다 위
  const gate = await handTask({ id: 'ta-run-id-gate', text: '게이트 손', tags: ['class=gate'], statePath: path });
  expect(launchArgs(gate.card)).toEqual(expect.arrayContaining(['--run-priority', '200'])); // 게이트 직진
  const plain = await handTask({ id: 'ta-run-id-plain', text: '보통 손', statePath: path });
  expect(plain.card.identity).toBeUndefined(); // 보통은 신분 줄을 안 남긴다(종전 그대로)
  expect(launchArgs(plain.card).includes('--run-priority')).toBe(false); // 칸 러브릭 그대로 — 값 없음
});

test('run identity 정본: parse/validate — 목록 밖 값은 거부한다', () => {
  expect(parseRunIdentityTag('class=landing')).toEqual({ key: 'class', value: 'landing' });
  expect(parseRunIdentityTag('care=icu')).toEqual({ key: 'care', value: 'icu' });
  expect(parseRunIdentityTag('rights=m')).toEqual({ key: 'rights', value: 'm' });
  expect(parseRunIdentityTag('protect=false')).toEqual({ key: 'protect', value: false });
  expect(() => parseRunIdentityTag('care=bogus')).toThrow('standard|special|icu');
  expect(() => parseRunIdentityTag('rights=x')).toThrow('s|m|l');
  const valid: RunIdentity = { class: 'idle', care: 'icu', rights: 's', protect: false, origin: { checklistId: 'C-1', version: '0.2.32', seat: 'OP', launcher: 'queue' } };
  expect(validateRunIdentity(valid)).toBe(valid);
  expect(() => validateRunIdentity({ class: 'bogus', care: 'standard', rights: 's', origin: { launcher: 'hand' } } as unknown as RunIdentity)).toThrow('gate|landing|critical|normal|idle');
  expect(() => validateRunIdentity({ class: 'normal', care: 'standard', rights: 's', origin: { launcher: 'bogus' } } as unknown as RunIdentity)).toThrow('dispatcher|hand|queue|doctor');
});

test('run identity 출생: 칸 우선순위·대표 표시 규칙', () => {
  expect(deriveBirthIdentity({ priority: 'P0' }, { launcher: 'hand' }))
    .toEqual({ class: 'critical', care: 'special', protect: true, origin: { launcher: 'hand' } });
  expect(deriveBirthIdentity({ priority: 'P1', title: '칸' }, { launcher: 'dispatcher' }))
    .toEqual({ class: 'normal', care: 'standard', protect: false, origin: { launcher: 'dispatcher' } });
  expect(deriveBirthIdentity({ priority: 'P2', title: '\u{1F451} 지시 칸' }, { launcher: 'hand' })) // 대표 표시는 care·protect 만 올린다.
    .toEqual({ class: 'normal', care: 'special', protect: true, origin: { launcher: 'hand' } });
  expect(runPriorityClass(null)).toBe('normal'); // GATE-PRIORITY «run priority» 흡수 — 없으면 normal
  expect(runPriorityClass({ class: 'landing' })).toBe('landing');
});

test('run identity 통합: 실제 P0 칸보드 픽스처에서 tasks hand → 카드 원장 신분 ⊕ 그 카드 발사 인자로 만든 대기열 줄 우선순위', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-run-identity-board-'));
  setElanousConfigDir(config);
  try {
    // 주입 seam 없이 실제 칸보드(체크리스트 원장)에 P0 칸을 적는다.
    const version = checklistDevVersion();
    addItem(version, { id: 'RUN-ID-P0-FIXTURE', title: '런 신분 P0 픽스처 칸', priority: 'P0' });
    addItem(version, { id: 'RUN-ID-P1-FIXTURE', title: '런 신분 P1 픽스처 칸', priority: 'P1' });
    const path = statePath();
    const hand = await cli(['task', 'hand', '--checklist', 'RUN-ID-P0-FIXTURE', '--seat', 'OP', '--json'], { taskStatePath: path, releaseVersions: () => [] });
    expect(hand.code ?? 0).toBe(0);
    const handed = JSON.parse(hand.lines[0]!) as { card: TaskCard; move: { command: string[] } };
    const stored = readTaskCard(handed.card.id, path)!; // 카드 상태 파일 = 원장 정본
    expect(stored.identity).toEqual({ class: 'critical', care: 'special', protect: true,
      origin: { checklistId: 'RUN-ID-P0-FIXTURE', version, seat: 'OP', launcher: 'hand' } });
    const plainHand = await cli(['task', 'hand', '--checklist', 'RUN-ID-P1-FIXTURE', '--seat', 'OP', '--json'], { taskStatePath: path, releaseVersions: () => [] });
    expect(plainHand.code ?? 0).toBe(0);
    const plain = JSON.parse(plainHand.lines[0]!) as { card: TaskCard; move: { command: string[] } };
    expect(readTaskCard(plain.card.id, path)?.identity?.class).toBe('normal');
    // 그 카드가 만든 발사 명령을 «실제 harness CLI» 로 돌린다 — 대기열 줄 우선순위는 harness 가 --run-priority 를 읽어 정한다.
    expect(handed.move.command).toEqual(expect.arrayContaining(['--run-priority', '150']));
    expect(plain.move.command.includes('--run-priority')).toBe(false);
    const queueRoot = mkdtempSync(join(tmpdir(), 'task-run-identity-queue-'));
    const launches: string[][] = [];
    const queue: HarnessQueueDeps = { root: queueRoot, authorShadow: () => {}, idleRequest: () => {}, processes: () => [], cap: () => 0,
      pool: () => ({ running: 0, pending: 0, reserved: 0, limit: 8 }), launch: async (_item, args) => { launches.push(args); return 901; }, log: () => {} };
    const harness = new Command().exitOverride();
    installHarnessCliCommand(harness, { registerSink: async () => {}, resolveSurface: async () => 'harness',
      say: async () => { throw Error('queue path must not dispatch directly'); }, ask: async () => { throw Error('queue path must not dispatch directly'); }, queue });
    const oldFlag = process.env.ELANOUS_HARNESS_QUEUE_DIRECT_SAY;
    const oldLaunch = process.env.ELANOUS_HARNESS_QUEUE_LAUNCH;
    const oldExit = process.exitCode;
    const oldPool = process.env.ELANOUS_POD_POOL;
    try {
      process.env.ELANOUS_POD_POOL = 'pool-test:1'; // 카드 명령은 --substrate pod — 풀은 명시(쿠버 컨텍스트에 안 닿는다 · 발사는 주입 launch)
      process.env.ELANOUS_HARNESS_QUEUE_DIRECT_SAY = '1';
      delete process.env.ELANOUS_HARNESS_QUEUE_LAUNCH;
      setUserConfigOverlay((config) => ({ ...config, harness: { ...config.harness, queue: { ...config.harness?.queue, directSay: true } } }));
      await harness.parseAsync(['node', 'elanous', ...plain.move.command]);
      await harness.parseAsync(['node', 'elanous', ...handed.move.command]);
      const rows = listHarnessQueue(queue);
      expect(rows).toHaveLength(2);
      const plainRow = rows.find((row) => row.input === plain.card.text)!;
      const row = rows.find((row) => row.input === handed.card.text)!;
      expect(row.priority).toBe(150); // critical 신분 → harness 가 읽은 줄 우선순위
      expect(plainRow.priority).not.toBe(150);
      expect(queueHeadBefore(row, plainRow)).toBe(true); // 늦게 와도 P0 신분 줄이 줄 머리를 잡는다
    } finally {
      setUserConfigOverlay(null); process.exitCode = oldExit ?? 0;
      if (oldFlag === undefined) delete process.env.ELANOUS_HARNESS_QUEUE_DIRECT_SAY; else process.env.ELANOUS_HARNESS_QUEUE_DIRECT_SAY = oldFlag;
      if (oldLaunch === undefined) delete process.env.ELANOUS_HARNESS_QUEUE_LAUNCH; else process.env.ELANOUS_HARNESS_QUEUE_LAUNCH = oldLaunch;
      if (oldPool === undefined) delete process.env.ELANOUS_POD_POOL; else process.env.ELANOUS_POD_POOL = oldPool;
      rmSync(queueRoot, { recursive: true, force: true });
    }
  } finally { resetElanousConfigDir(); }
});

test('run identity: tasks tag <card> k=v 칸 꼴 그대로 성공 — --by 없으면 ELANOUS_TRACK, 없으면 unknown', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-noby', text: '태그 by 기본', tags: ['class=normal'], statePath: path });
  const oldTrack = process.env.ELANOUS_TRACK;
  try {
    delete process.env.ELANOUS_TRACK;
    const plain = await cli(['task', 'tag', card.id, 'class=gate'], { taskStatePath: path });
    expect(plain.code ?? 0).toBe(0);
    process.env.ELANOUS_TRACK = 'MK';
    const tracked = await cli(['task', 'tag', card.id, 'care=icu'], { taskStatePath: path });
    expect(tracked.code ?? 0).toBe(0);
  } finally { if (oldTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = oldTrack; }
  const audits = readTaskCard(card.id, path)!.history.filter((item) => item.event === RUN_TAG_CHANGE_EVENT);
  expect(audits.map((item) => [item.from, item.to, item.by])).toEqual([['normal', 'gate', 'unknown'], ['미기록', 'icu', 'MK']]); // care 는 확인된 적 없다
});

test('run identity: 주입한 칸 조회의 «칸 없음»이 최종 — 기본 칸보드에 같은 id 의 P0 칸이 있어도 재조회하지 않는다', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-run-identity-injected-'));
  setElanousConfigDir(config);
  try {
    addItem(checklistDevVersion(), { id: 'RUN-ID-SHADOW-P0', title: '기본 칸보드의 P0 칸', priority: 'P0' });
    const path = statePath();
    // 반증: 조회기 없이 판을 넘기면 그 칸보드가 P0 를 읽어 critical 로 태어난다.
    const fromBoard = await handTask({ id: 'ta-run-id-board', text: '기본 보드', checklistId: 'RUN-ID-SHADOW-P0', checklistVersion: checklistDevVersion(), statePath: path });
    expect(fromBoard.card.identity?.class).toBe('critical');
    const injected = await handTask({ id: 'ta-run-id-injected', text: '주입 없음', checklistId: 'RUN-ID-SHADOW-P0', checklistCell: () => undefined, statePath: path });
    expect(injected.card.identity).toBeUndefined();
    expect(launchArgs(injected.card).includes('--run-priority')).toBe(false);
  } finally { resetElanousConfigDir(); }
});

test('run identity: tasks hand --tag class=gate "할 일" — 옵션을 앞에 써도 본문은 태그가 아니다(반복 수집)', async () => {
  const path = statePath();
  const res = await cli(['task', 'hand', '--tag', 'class=gate', '--tag', 'protect=true', '할 일', '--json'], { taskStatePath: path });
  expect(res.code ?? 0).toBe(0);
  const { card } = JSON.parse(res.lines[0]!) as { card: TaskCard };
  expect(card.text).toBe('할 일');
  expect(card.identity?.class).toBe('gate');
  expect(card.identity?.protect).toBe(true);
});

test('run identity ②: 칸 조회 실패 ⊕ --tag class=… 하나 — 명시 태그만 신분에 담고 나머지는 원장·tasks show 모두 «미기록»', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-partial', text: '칸 못 읽음 ⊕ 태그 하나', checklistId: 'UNKNOWN-CELL-ID', seat: 'OP',
    checklistCell: () => undefined, tags: ['class=gate'], statePath: path });
  // 반증: 수리 전엔 deriveBirthIdentity({}) 가 care=standard·rights=s·protect=false 를 사실처럼 채웠다.
  expect(card.identity).toEqual({ class: 'gate', origin: { checklistId: 'UNKNOWN-CELL-ID', seat: 'OP', launcher: 'hand' } });
  const stored = readTaskCard('ta-run-id-partial', path)!;
  expect(stored.identity?.care).toBeUndefined();
  expect(stored.identity?.rights).toBeUndefined();
  expect(stored.identity?.protect).toBeUndefined();
  const show = await cli(['task', 'show', 'ta-run-id-partial'], { taskStatePath: path });
  expect(show.code ?? 0).toBe(0);
  expect(show.lines).toContain('신분 class=gate · care=미기록 · rights=미기록 · protect=미기록 — 출생 UNKNOWN-CELL-ID · OP · hand');
  expect(show.lines.join('\n')).not.toContain('care=standard');
});

test('run identity ③: 신분 없는 옛 카드 tasks tag — 칸을 다시 조회해 출생값을 세우고 출생 자리는 지어내지 않는다', async () => {
  const path = statePath();
  const lookups: string[] = [];
  const { card } = await handTask({ id: 'ta-run-id-old-ok', text: '옛 카드', checklistId: 'OLD-P0-CELL', seat: 'MK', checklistCell: () => undefined, statePath: path });
  {
    expect(card.identity).toBeUndefined();
    const changed = runTagChange(card.id, { tag: 'care=icu', by: 'OP', checklistCell: (id) => { lookups.push(id); return { title: '칸', priority: 'P0', version: '0.2.31' }; } }, path)!;
    expect(lookups).toEqual(['OLD-P0-CELL']); // 재조회했다
    // 반증: 수리 전엔 재조회 없이 class=normal·protect=false ⊕ launcher='hand' 로 확정했다.
    expect(changed.identity).toEqual({ class: 'critical', care: 'icu', protect: true, origin: { checklistId: 'OLD-P0-CELL', version: '0.2.31', seat: 'MK' } });
    expect(changed.identity?.origin.launcher).toBeUndefined();
    const audit = changed.history.filter((item) => item.event === RUN_TAG_CHANGE_EVENT)[0]!;
    expect([audit.from, audit.to]).toEqual(['special', 'icu']);
  }
});

test('run identity ③: 신분 없는 옛 카드 tasks tag — 재조회도 실패하면 명시 태그만 담고 나머지·출생 자리는 «미기록»', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-old-miss', text: '옛 카드', checklistId: 'GONE-CELL', checklistCell: () => undefined, statePath: path });
  const changed = runTagChange(card.id, { tag: 'class=landing', by: 'OP', checklistCell: () => undefined }, path)!;
  expect(changed.identity).toEqual({ class: 'landing', origin: { checklistId: 'GONE-CELL' } });
  const audit = changed.history.filter((item) => item.event === RUN_TAG_CHANGE_EVENT)[0]!;
  expect([audit.from, audit.to]).toEqual(['미기록', 'landing']);
  const show = await cli(['task', 'show', card.id], { taskStatePath: path });
  expect(show.lines).toContain('신분 class=landing · care=미기록 · rights=미기록 · protect=미기록 — 출생 GONE-CELL');
});

test('run identity ③ CLI: tasks tag 기본 조회가 실제 칸보드에서 옛 카드의 칸을 다시 읽는다', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-run-identity-relookup-'));
  setElanousConfigDir(config);
  try {
    const version = checklistDevVersion();
    addItem(version, { id: 'RUN-ID-RELOOKUP-P0', title: '옛 카드 P0 칸', priority: 'P0' });
    const path = statePath();
    const { card } = await handTask({ id: 'ta-run-id-relookup', text: '옛 카드', checklistId: 'RUN-ID-RELOOKUP-P0', checklistCell: () => undefined, statePath: path });
    expect(card.identity).toBeUndefined();
    setCardChecklistVersion(path, card.id, version); // 판을 아는 옛 카드(입양 카드처럼)
    const tag = await cli(['task', 'tag', card.id, 'rights=m', '--by', 'OP'], { taskStatePath: path });
    expect(tag.code ?? 0).toBe(0);
    expect(readTaskCard(card.id, path)?.identity).toEqual({ class: 'critical', care: 'special', rights: 'm', protect: true,
      origin: { checklistId: 'RUN-ID-RELOOKUP-P0', version } });
  } finally { resetElanousConfigDir(); }
});

test('run identity 정본: 칸마다 optional — 있는 칸만 검증하고 없는 칸은 «미기록»', () => {
  const partial: RunIdentity = { class: 'gate', origin: {} };
  expect(validateRunIdentity(partial)).toBe(partial);
  expect(() => validateRunIdentity({ care: 'bogus', origin: {} } as unknown as RunIdentity)).toThrow('standard|special|icu');
  // 출생 기록이 없으면 «미기록»(빈 출생 기록) — 거부하지도 지어내지도 않는다(RUN-IDENTITY-TAGS-2).
  expect(validateRunIdentity({ class: 'gate' } as unknown as RunIdentity)).toEqual({ class: 'gate', origin: {} });
  expect(runPriorityClass(partial)).toBe('gate');
  expect(runPriorityClass({ origin: {} } as RunIdentity)).toBe('normal'); // 승인·선점은 normal 로 «읽을» 뿐
});

test('run identity 출생: 읽은 칸이라도 priority·title 이 비면 그 값에서 파생되는 칸은 «미기록»', async () => {
  // 반증: 수리 전엔 빈 priority/title 이 class=normal·care=standard·protect=false 로 확정됐다.
  expect(deriveBirthIdentity({}, { launcher: 'hand' })).toEqual({ origin: { launcher: 'hand' } });
  expect(deriveBirthIdentity({ priority: '  ', title: '' }, { launcher: 'hand' })).toEqual({ origin: { launcher: 'hand' } });
  expect(deriveBirthIdentity({ priority: 'P1' }, { launcher: 'hand' })).toEqual({ class: 'normal', origin: { launcher: 'hand' } }); // 대표 여부 모름 · rights 는 근거가 없어 미기록
  expect(deriveBirthIdentity({ title: '칸' }, { launcher: 'hand' })).toEqual({ origin: { launcher: 'hand' } }); // P0 여부 모름
  expect(deriveBirthIdentity({ title: '\u{1F451} 칸' }, { launcher: 'hand' })).toEqual({ care: 'special', protect: true, origin: { launcher: 'hand' } }); // 대표 는 보이면 올린다 · class 는 모름 · rights 는 근거가 없어 미기록
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-blank-cell', text: '빈 칸 값', checklistId: 'BLANK-CELL', checklistCell: () => ({ version: '0.2.31' }), statePath: path });
  expect(card.identity).toEqual({ origin: { checklistId: 'BLANK-CELL', version: '0.2.31', launcher: 'hand' } });
  const show = await cli(['task', 'show', card.id], { taskStatePath: path });
  expect(show.lines).toContain('신분 class=미기록 · care=미기록 · rights=미기록 · protect=미기록 — 출생 BLANK-CELL · 0.2.31 · hand');
  expect(launchArgs(card).includes('--run-priority')).toBe(false);
});

test('RUN-IDENTITY-TAGS-2 · RUN-IDENTITY-RIGHTS: 출생 rights 는 명시 태그만 기록한다 — 근거 없음 미기록 · 명시 태그 입력 값 보존', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-run-identity-rights-'));
  setElanousConfigDir(config);
  try {
    const version = checklistDevVersion();
    addItem(version, { id: 'RUN-ID-RIGHTS-CLI', title: 'rights 출생 확인', priority: 'P0' });
    const path = statePath();
    // ① 실제 task hand CLI가 조회한 체크리스트에는 권한 출처가 없으므로 rights 를 추정하지 않는다.
    const noBasis = await cli(['task', 'hand', '--checklist', 'RUN-ID-RIGHTS-CLI', '--version', version, '--json'],
      { taskStatePath: path, releaseVersions: () => [] });
    expect(noBasis.code ?? 0).toBe(0);
    const noBasisResult = JSON.parse(noBasis.lines[0]!);
    expect(noBasisResult).toMatchObject({ mode: 'shadow', launched: false });
    const noBasisCard = noBasisResult.card as TaskCard;
    expect(noBasisCard.identity?.rights).toBeUndefined();
    expect(readTaskCard(noBasisCard.id, path)?.identity?.rights).toBeUndefined();
    expect(noBasisCard.identity?.class).toBe('critical');
    // ② 실제 task hand CLI의 명시 태그는 카드 원장에 입력 값을 보존한다. --live를 주지 않아 발사는 없다.
    const tagged = await cli(['task', 'hand', '--checklist', 'RUN-ID-RIGHTS-CLI', '--version', version, '--tag', 'rights=m', '--json'],
      { taskStatePath: path, releaseVersions: () => [] });
    expect(tagged.code ?? 0).toBe(0);
    const taggedResult = JSON.parse(tagged.lines[0]!);
    expect(taggedResult).toMatchObject({ mode: 'shadow', launched: false });
    const taggedCard = taggedResult.card as TaskCard;
    expect(taggedCard.identity?.rights).toBe('m');
    expect(readTaskCard(taggedCard.id, path)?.identity?.rights).toBe('m');
  } finally {
    resetElanousConfigDir();
    rmSync(config, { recursive: true, force: true });
  }
});

test('RUN-IDENTITY-TAGS-2 ①: 원장 신분의 출생 기록 형태·타입이 틀리면 거부한다(배열 · 문자열 아닌 checklistId/version/seat)', () => {
  const ok: RunIdentity = { class: 'normal', origin: { checklistId: 'CELL', version: '0.2.31', seat: 'OP', launcher: 'hand' } };
  expect(validateRunIdentity(ok)).toBe(ok);
  expect(() => validateRunIdentity({ class: 'gate', origin: [] } as unknown as RunIdentity)).toThrow('origin 은 객체다');
  expect(() => validateRunIdentity({ class: 'gate', origin: ['CELL'] } as unknown as RunIdentity)).toThrow('origin 은 객체다');
  expect(() => validateRunIdentity({ class: 'gate', origin: null } as unknown as RunIdentity)).toThrow('origin 은 객체다');
  expect(() => validateRunIdentity({ class: 'gate', origin: 'CELL' } as unknown as RunIdentity)).toThrow('origin 은 객체다');
  expect(() => validateRunIdentity({ origin: { checklistId: 7 } } as unknown as RunIdentity)).toThrow('origin.checklistId 는 문자열이다');
  expect(() => validateRunIdentity({ origin: { version: 0.231 } } as unknown as RunIdentity)).toThrow('origin.version 는 문자열이다');
  expect(() => validateRunIdentity({ origin: { seat: { id: 'OP' } } } as unknown as RunIdentity)).toThrow('origin.seat 는 문자열이다');
  expect(() => validateRunIdentity([] as unknown as RunIdentity)).toThrow('run identity 는 객체다');
});

test('RUN-IDENTITY-TAGS-2 ①: tasks tag 가 출생 기록이 틀린 원장 카드를 적기 전에 거부한다(카드 불변)', () => {
  const path = statePath();
  const card: TaskCard = { id: 'ta-run-id-bad-origin', text: '틀린 출생', createdAt: '2026-10-16T00:00:00.000Z', status: 'handed', history: [],
    identity: { class: 'normal', origin: [] } as unknown as RunIdentity };
  writeFileSync(path, JSON.stringify({ tasks: { [card.id]: card } }));
  expect(() => runTagChange(card.id, { tag: 'class=gate', by: 'OP' }, path)).toThrow('origin 은 객체다');
  expect(readTaskCard(card.id, path)?.identity?.class).toBe('normal');
  expect(readTaskCard(card.id, path)?.history.length).toBe(0);
});

test('RUN-IDENTITY-TAGS-2 ②: 판이 다른 같은 id(우선순위 다름) — handTask 는 받은 판에서 읽고, 판을 모르면 확정하지 않는다', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-run-identity-version-'));
  setElanousConfigDir(config);
  try {
    const dev = checklistDevVersion();
    const other = '9.9.9';
    addItem(dev, { id: 'RUN-ID-TWO-BOARDS', title: '개발 판 칸', priority: 'P1' });
    addItem(other, { id: 'RUN-ID-TWO-BOARDS', title: '다른 판 칸', priority: 'P0' }, { allowDuplicateId: true });
    const path = statePath();
    // 반증: 수리 전엔 판을 넘길 길이 없어 늘 개발 판(P1 → normal)을 읽었다.
    const onOther = await handTask({ id: 'ta-run-id-other-board', text: '다른 판', checklistId: 'RUN-ID-TWO-BOARDS', checklistVersion: other, statePath: path });
    expect(onOther.card.identity).toEqual({ class: 'critical', care: 'special', protect: true,
      origin: { checklistId: 'RUN-ID-TWO-BOARDS', version: other, launcher: 'hand' } });
    expect(launchArgs(onOther.card)).toContain('--run-priority');
    const onDev = await handTask({ id: 'ta-run-id-dev-board', text: '개발 판', checklistId: 'RUN-ID-TWO-BOARDS', checklistVersion: dev, statePath: path });
    expect(onDev.card.identity?.class).toBe('normal');
    expect(onDev.card.identity?.origin.version).toBe(dev);
    expect(launchArgs(onDev.card).includes('--run-priority')).toBe(false);
    // 판 모름 — 개발 판의 같은 id 를 그 칸이라 짐작하지 않는다(«미기록»): 태그가 없으면 신분 없음 · 있으면 태그만.
    const unknown = await handTask({ id: 'ta-run-id-no-board', text: '판 모름', checklistId: 'RUN-ID-TWO-BOARDS', statePath: path });
    expect(unknown.card.identity).toBeUndefined();
    const unknownTagged = await handTask({ id: 'ta-run-id-no-board-tag', text: '판 모름 ⊕ 태그', checklistId: 'RUN-ID-TWO-BOARDS', seat: 'OP', tags: ['rights=m'], statePath: path });
    expect(unknownTagged.card.identity).toEqual({ rights: 'm', origin: { checklistId: 'RUN-ID-TWO-BOARDS', seat: 'OP', launcher: 'hand' } });
    // 통합: tasks hand --checklist … --version <다른 판> — CLI 가 칸을 찾은 판을 handTask 에 넘긴다(개발 판 밖 칸).
    const res = await cli(['task', 'hand', '--checklist', 'RUN-ID-TWO-BOARDS', '--version', other, '--json'], { taskStatePath: path, releaseBoard: () => [{ level: 'task', id: 'RUN-ID-TWO-BOARDS', title: '대상 경로: src/x.ts' }] as never });
    expect(res.code ?? 0).toBe(0);
    const viaCli = (JSON.parse(res.lines[0]!) as { card: TaskCard }).card;
    expect(viaCli.identity?.class).toBe('critical');
    expect(viaCli.identity?.origin.version).toBe(other);
  } finally { resetElanousConfigDir(); }
});

function setCardChecklistVersion(path: string, id: string, version: string | undefined): void {
  const state = JSON.parse(readFileSync(path, 'utf8')) as { tasks: Record<string, TaskCard> };
  if (version === undefined) delete state.tasks[id]!.checklistVersion; else state.tasks[id]!.checklistVersion = version;
  writeFileSync(path, JSON.stringify(state));
}

test('RUN-IDENTITY-TAGS-2 ②: 옛 카드 tasks tag — 판을 아는 카드는 그 판에서 다시 읽고, 판을 모르면 개발 판을 짐작하지 않는다', async () => {
  const config = mkdtempSync(join(tmpdir(), 'task-run-identity-tag-version-'));
  setElanousConfigDir(config);
  try {
    const dev = checklistDevVersion();
    const other = '9.9.8';
    addItem(dev, { id: 'RUN-ID-OLD-TWO', title: '개발 판 칸', priority: 'P1' });
    addItem(other, { id: 'RUN-ID-OLD-TWO', title: '다른 판 칸', priority: 'P0' }, { allowDuplicateId: true });
    const path = statePath();
    const known = await handTask({ id: 'ta-run-id-old-known', text: '옛 카드 · 판 앎', checklistId: 'RUN-ID-OLD-TWO', checklistCell: () => undefined, statePath: path });
    setCardChecklistVersion(path, known.card.id, other);
    const tagKnown = await cli(['task', 'tag', known.card.id, 'rights=m', '--by', 'OP'], { taskStatePath: path });
    expect(tagKnown.code ?? 0).toBe(0);
    expect(readTaskCard(known.card.id, path)?.identity).toEqual({ class: 'critical', care: 'special', rights: 'm', protect: true,
      origin: { checklistId: 'RUN-ID-OLD-TWO', version: other } });
    // 반증: 수리 전엔 판 없는 카드도 개발 판(P1)을 읽어 class=normal·origin.version=<개발 판> 을 확정했다.
    const unknown = await handTask({ id: 'ta-run-id-old-unknown', text: '옛 카드 · 판 모름', checklistId: 'RUN-ID-OLD-TWO', checklistCell: () => undefined, statePath: path });
    const tagUnknown = await cli(['task', 'tag', unknown.card.id, 'rights=m', '--by', 'OP'], { taskStatePath: path });
    expect(tagUnknown.code ?? 0).toBe(0);
    expect(readTaskCard(unknown.card.id, path)?.identity).toEqual({ rights: 'm', origin: { checklistId: 'RUN-ID-OLD-TWO' } });
    const show = await cli(['task', 'show', unknown.card.id], { taskStatePath: path });
    expect(show.lines).toContain('신분 class=미기록 · care=미기록 · rights=m · protect=미기록 — 출생 RUN-ID-OLD-TWO');
  } finally { resetElanousConfigDir(); }
});

test('RUN-IDENTITY-TAGS-2 ②: tasks tag 재조회 사이 카드 판이 바뀌면 옛 판의 신분을 적지 않는다', async () => {
  const path = statePath();
  const { card } = await handTask({ id: 'ta-run-id-old-race', text: '옛 카드', checklistId: 'RACE-CELL', checklistCell: () => undefined, statePath: path });
  setCardChecklistVersion(path, card.id, '0.2.31');
  const changed = runTagChange(card.id, { tag: 'rights=m', by: 'OP', checklistCell: () => {
    setCardChecklistVersion(path, card.id, '0.2.32'); // 잠금 밖 재조회 동안 판이 바뀐다
    return { title: '칸', priority: 'P0', version: '0.2.31' };
  } }, path)!;
  // 반증: 수리 전엔 checklistId 만 대조해 0.2.31 의 P0 신분(critical)을 0.2.32 카드에 적었다.
  expect(changed.identity).toEqual({ rights: 'm', origin: { checklistId: 'RACE-CELL' } });
  expect(changed.checklistVersion).toBe('0.2.32');
});

test('RUN-IDENTITY-TAGS-2 (a): 출생 기록은 plain object 만 — Date·배열·클래스 인스턴스는 거부, 원형 null 객체는 받는다', () => {
  class Origin { checklistId = 'CELL'; }
  expect(() => validateRunIdentity({ class: 'gate', origin: new Date(0) } as unknown as RunIdentity)).toThrow('origin 은 객체다');
  expect(() => validateRunIdentity({ class: 'gate', origin: new Origin() } as unknown as RunIdentity)).toThrow('origin 은 객체다');
  expect(() => validateRunIdentity({ class: 'gate', origin: ['CELL'] } as unknown as RunIdentity)).toThrow('origin 은 객체다');
  const bare = Object.assign(Object.create(null) as object, { checklistId: 'CELL' });
  const ok = { class: 'gate', origin: bare } as unknown as RunIdentity;
  expect(validateRunIdentity(ok)).toBe(ok);
});

test('RUN-IDENTITY-TAGS-2 (b): 주입 조회 결과의 판 ≠ 기대 판(카드 checklistVersion·넘긴 판)이면 칸 파생 신분을 확정하지 않는다', async () => {
  const path = statePath();
  const otherBoardP0 = () => ({ title: '칸', priority: 'P0', version: '0.2.32' });
  // handTask: 넘긴 판 0.2.31 인데 조회기가 0.2.32 의 P0 칸을 돌려준다 → 명시 태그만.
  const handed = await handTask({ id: 'ta-run-id-mismatch-hand', text: '판 불일치', checklistId: 'MISMATCH-CELL', checklistVersion: '0.2.31',
    checklistCell: otherBoardP0, tags: ['rights=m'], statePath: path });
  // 반증: 수리 전엔 v2 출생 기록 ⊕ critical 을 적었다.
  expect(handed.card.identity).toEqual({ rights: 'm', origin: { checklistId: 'MISMATCH-CELL', launcher: 'hand' } });
  expect(launchArgs(handed.card).includes('--run-priority')).toBe(false);
  // 같은 판이면 확정한다(대조군).
  const same = await handTask({ id: 'ta-run-id-match-hand', text: '판 일치', checklistId: 'MISMATCH-CELL', checklistVersion: '0.2.32', checklistCell: otherBoardP0, statePath: path });
  expect(same.card.identity?.class).toBe('critical');
  // runTagChange: 카드 판 0.2.31 · 조회기가 0.2.32 칸 → 명시 태그만.
  const old = await handTask({ id: 'ta-run-id-mismatch-tag', text: '옛 카드', checklistId: 'MISMATCH-CELL', checklistCell: () => undefined, statePath: path });
  setCardChecklistVersion(path, old.card.id, '0.2.31');
  const changed = runTagChange(old.card.id, { tag: 'rights=m', by: 'OP', checklistCell: otherBoardP0 }, path)!;
  expect(changed.identity).toEqual({ rights: 'm', origin: { checklistId: 'MISMATCH-CELL' } });
});

// ── TA-WORK-ORDER — 작업 지시서(work order) 스키마와 `tasks hand` 받기 첫 조각 ──

function workOrderFile(body: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'task-work-order-')), 'cell.work-order.json');
  writeFileSync(file, body);
  return file;
}

const fullWorkOrder = {
  lifeId: 'life-9f21', cellId: 'TA-WORK-ORDER', version: '0.2.33', landBy: '2026-10-15T00:00:00+09:00',
  identityTags: 'class=feat · care=normal · rights=rw · origin=op · rework=0',
  priority: '신호 order 1 · 승수 S · 판정자 대표',
  verdictSignal: '관측: focused 테스트 통과 · 기대: bun test src/task-agent/task-hand.test.ts 0 fail',
  contract: 'bun test src/task-agent/task-hand.test.ts → 26 pass / 0 fail',
  boundary: 'src/task-agent/task-hand.ts · src/task-agent/task-hand.test.ts · 신설 src/task-agent/work-order.ts',
  budget: '시간 4h · 모델 tier=best · Pod 자리 1 · 재작업 상한 2',
  peers: '선행 CARD-TARGET-PATHS · 짝 없음',
  precedents: '같은 칸 앞 생애 없음 — must-fix 서명 0',
  escalation: '판정선 밖이면 조율자(OP)에게 · 돈·보안은 대표 결정',
};

test('COORD-ENTRANCE-FOLD: 실제 tasks hand work-order 발사가 원문 hash 행을 남기고 tick 은 3일 streak 를 감지한다', async () => {
  const root = mkdtempSync(join(tmpdir(), 'coord-work-order-dispatch-'));
  const repoRoot = join(root, 'repo');
  const state = join(root, 'task-agent-actions.json');
  const file = join(root, 'coord.work-order.json');
  const order = buildWorkOrder({ cellId: 'COORD-ENTRANCE-FOLD', version: '0.2.42', priority: 'P0', boundary: 'src/loops/orchestrator/tick.ts',
    budget: 'time=6900s usd=1 tier=low pod=aws1 rework=1', contract: 'coordinator-shadow 원문 hash 행', escalation: 'OP' });
  writeFileSync(file, `${JSON.stringify(order)}\n`);
  const savedAgent = process.env.ELANOUS_SEAT;
  const savedAiAgent = process.env.AI_AGENT;
  const days = ['2026-10-27T12:00:00Z', '2026-10-28T12:00:00Z', '2026-10-29T12:00:00Z'];
  const launches: string[] = [];
  process.env.ELANOUS_SEAT = 'builder-4';
  try {
    for (const day of days) {
      const response = await cli(['tasks', 'hand', file, '--seat', 'UX', '--live', '--json'], {
        taskStatePath: state,
        coordinatorShadowRoot: repoRoot,
        taskNow: () => new Date(day),
        taskLauncher: (args, _cwd, context) => { launches.push(context!.runId); return { runId: context!.runId }; },
      });
      if (response.code !== 0) throw new Error(response.lines.join('\n'));
      expect(JSON.parse(response.lines[0]!).launched).toBe(true);
    }
    expect(launches).toHaveLength(3);
    const journal = coordinatorShadowJournalPath(repoRoot);
    const rows = readFileSync(journal, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    const directive = createHash('sha256').update(renderWorkOrderGoal(order)).digest('hex');
    expect(rows).toEqual(days.map((day) => ({ date: day.slice(0, 10), agent: 'builder-4', recipient: 'UX', cell: order.cellId, directive })));
    const decisionsDir = join(root, 'decisions');
    const raised = await tickCoordinatorShadow({ root: repoRoot, stateDir: decisionsDir, now: () => new Date(days[2]!) });
    expect<unknown>(raised.evidence).toEqual({ agent: 'builder-4', recipient: 'UX', cell: order.cellId, directive, dates: days.map((day) => day.slice(0, 10)) });
    expect(raised.cardId).toBeDefined();
    // 수신 seat는 호출자 agent의 증거가 아니다. 호출자 식별자가 없으면 기록을 생략한다.
    delete process.env.ELANOUS_SEAT;
    delete process.env.AI_AGENT;
    const unknownCaller = await cli(['tasks', 'hand', file, '--seat', 'UX', '--live', '--json'], {
      taskStatePath: state,
      coordinatorShadowRoot: repoRoot,
      taskNow: () => new Date('2026-10-30T12:00:00Z'),
      taskLauncher: (args, _cwd, context) => ({ runId: context!.runId }),
    });
    expect(unknownCaller.code).toBe(0);
    expect(readFileSync(journal, 'utf8').trim().split('\n')).toHaveLength(3);
    process.env.ELANOUS_SEAT = 'builder-4';
    const failed = await cli(['tasks', 'hand', file, '--seat', 'UX', '--live', '--json'], {
      taskStatePath: state,
      coordinatorShadowRoot: repoRoot,
      taskNow: () => new Date('2026-10-31T12:00:00Z'),
      taskLauncher: () => { throw new Error('launcher rejected dispatch'); },
    });
    expect(failed.code).toBe(1);
    expect(readFileSync(journal, 'utf8').trim().split('\n')).toHaveLength(3);
  } finally {
    if (savedAgent === undefined) delete process.env.ELANOUS_SEAT; else process.env.ELANOUS_SEAT = savedAgent;
    if (savedAiAgent === undefined) delete process.env.AI_AGENT; else process.env.AI_AGENT = savedAiAgent;
    rmSync(root, { recursive: true, force: true });
  }
// MAKE-CODE-UNIT-THIN — 다섯 번의 live hand 가 각각 make-code graph run 을 돈다. 묶음 부하 여유를 위해 60s 상한을 둔다.
}, 60000);

test('COORD-ENTRANCE-FOLD: 중첩 cwd의 실제 tasks hand 진입은 주입 없이 checkout 루트에 기록한다', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'coord-shadow-nested-cwd-'));
  const repoRoot = join(temp, 'repo');
  const nested = join(repoRoot, 'packages', 'nested');
  const stateDir = join(temp, 'state');
  const state = join(temp, 'task-agent-actions.json');
  const orderFile = join(temp, 'nested.work-order.json');
  mkdirSync(nested, { recursive: true });
  execFileSync('git', ['init', '-q', repoRoot]);
  // A live hand refuses a work order whose critical fields (boundary · budget · contract · escalation) are «모름».
  const order = buildWorkOrder({ cellId: 'COORD-NESTED-CWD', version: '0.2.42', priority: 'P0', boundary: 'src/loops/orchestrator/tick.ts',
    budget: 'time=6900s usd=1 tier=low pod=aws1 rework=1', contract: 'coordinator-shadow 원문 hash 행', escalation: 'OP' });
  writeFileSync(orderFile, `${JSON.stringify(order)}\n`);
  const modulePath = join(import.meta.dir, '../cli/tasks-cli.ts');
  const commanderModule = import.meta.resolve('commander');
  const script = `
    const { Command } = await import(process.env.COMMANDER_MODULE);
    const { registerTasksCommands } = await import(process.env.TASKS_CLI_MODULE);
    const program = new Command().name('elanous').exitOverride();
    registerTasksCommands(program, {
      taskStatePath: process.env.TASK_STATE_PATH,
      taskNow: () => new Date('2026-10-29T12:00:00Z'),
      taskLauncher: (_args, _cwd, context) => ({ runId: context.runId }),
    });
    await program.parseAsync(['node', 'elanous', 'tasks', 'hand', process.env.ORDER_FILE, '--seat', 'UX', '--live', '--json']);
  `;
  const env: NodeJS.ProcessEnv = { ...process.env, TASKS_CLI_MODULE: modulePath, COMMANDER_MODULE: commanderModule, TASK_STATE_PATH: state, ORDER_FILE: orderFile,
    ELANOUS_SEAT: 'builder-4', ELANOUS_STATE_DIR: stateDir };
  delete env.AI_AGENT;
  delete env.ELANOUS_CONFIG_DIR;
  try {
    const child = Bun.spawn([process.execPath, '-e', script], { cwd: nested, env, stdout: 'pipe', stderr: 'pipe' });
    const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
    const journal = coordinatorShadowJournalPath(repoRoot);
    const rows = readFileSync(journal, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ agent: 'builder-4', recipient: 'UX', cell: order.cellId });
    const result = await tickCoordinatorShadow({ root: repoRoot, stateDir: join(temp, 'decisions'), now: () => new Date('2026-10-29T12:00:00Z'),
      dispatches: [rows[0], { ...rows[0], date: '2026-10-27' }, { ...rows[0], date: '2026-10-28' }] });
    expect(result.evidence?.recipient).toBe('UX');
    expect(result.cardId).toBeDefined();
  } finally { rmSync(temp, { recursive: true, force: true }); }
}, 40000);

test('TA-WORK-ORDER ① 칸 아홉이 찬 지시서는 work-order 로 펼쳐지고 unknownFields 가 0이다', () => {
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'work-order-full-capture', emit: (rec) => { if (rec.category === 'task-agent.work-order') events.push(rec); } });
  let resolved: ReturnType<typeof resolveHandText>;
  try { resolved = resolveHandText(workOrderFile(JSON.stringify(fullWorkOrder))); } finally { off(); }
  expect(resolved.kind).toBe('work-order');
  expect(resolved).toMatchObject({ kind: 'work-order', path: expect.any(String), order: { cellId: 'TA-WORK-ORDER', unknownFields: [] } });
  if (resolved.kind !== 'work-order') return;
  const lines = resolved.text.split('\n');
  expect(lines[0]).toBe(`대상 경로: ${fullWorkOrder.boundary}`);
  expect(lines[1]).toBe(`현재 계약: ${fullWorkOrder.contract}`);
  expect(resolved.text).toContain(`칸 ${fullWorkOrder.cellId}`);
  expect(resolved.text).not.toContain('모름');
  expect(events).toContainEqual(expect.objectContaining({ event: 'parsed', data: expect.objectContaining({ cellId: 'TA-WORK-ORDER', unknownFields: [] }) }));
});

test('TA-WORK-ORDER ② 칸 셋이 빠진 지시서는 거부하지 않고 «모름»으로 채워 unknownFields 3 에 적는다', () => {
  const { identityTags: _identityTags, peers: _peers, precedents: _precedents, ...partial } = fullWorkOrder;
  const resolved = resolveHandText(workOrderFile(JSON.stringify(partial)));
  expect(resolved.kind).toBe('work-order');
  if (resolved.kind !== 'work-order') return;
  expect(resolved.order.unknownFields).toEqual(['identityTags', 'peers', 'precedents']);
  expect(resolved.order.peers).toBe('모름');
  const lines = resolved.text.split('\n');
  expect(lines[0]).toBe(`대상 경로: ${partial.boundary}`);
  expect(lines[1]).toBe(`현재 계약: ${partial.contract}`);
  expect(lines.filter((line) => line.includes('모름'))).toHaveLength(3);
});

test('TA-WORK-ORDER 경계·예산·계약·올림 중 하나라도 «모름» 이면 발사를 거부한다', () => {
  for (const field of ['boundary', 'budget', 'contract', 'escalation'] as const) {
    const { [field]: _dropped, ...partial } = fullWorkOrder;
    expect(resolveHandText(workOrderFile(JSON.stringify(partial)))).toMatchObject({ kind: 'rejected', reason: expect.stringContaining(field) });
    expect(resolveHandText(workOrderFile(JSON.stringify({ ...fullWorkOrder, [field]: '  ' })))).toMatchObject({ kind: 'rejected' });
    expect(resolveHandText(workOrderFile(JSON.stringify({ ...fullWorkOrder, [field]: '모름' })))).toMatchObject({ kind: 'rejected', reason: expect.stringContaining(field) });
  }
  expect(resolveHandText(workOrderFile(JSON.stringify(fullWorkOrder))).kind).toBe('work-order');
});

test('TA-BUDGET: tasks hand 가 지시서 예산의 time 을 발사 환경으로 싣는다 — Pod Job 수명 소비자가 읽는 키(usd 는 싣지 않는다)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ta-budget-env-'));
  const file = join(root, 'budget.work-order.json');
  writeFileSync(file, JSON.stringify({ ...fullWorkOrder, budget: 'time=1800s usd=2.5' }));
  const envs: Array<Record<string, string>> = [];
  try {
    const response = await cli(['tasks', 'hand', file, '--seat', 'UX', '--live', '--json'], {
      taskStatePath: join(root, 'task-agent-actions.json'),
      coordinatorShadowRoot: join(root, 'repo'),
      taskLauncher: (_args, _cwd, context) => { envs.push({ ...context!.env } as Record<string, string>); return { runId: context!.runId }; },
    });
    if (response.code !== 0) throw new Error(response.lines.join('\n'));
    expect(envs).toHaveLength(1);
    expect(envs[0]!.ELANOUS_TA_WALL_SEC).toBe('1800');
    expect(Object.keys(envs[0]!).filter((key) => key.startsWith('ELANOUS_TA_'))).toEqual(['ELANOUS_TA_WALL_SEC']);
  } finally { rmSync(root, { recursive: true, force: true }); }
  // 지시서가 없거나 예산 형식이 틀리면 키를 싣지 않는다(발사를 막지도 않는다 — 거부는 후속 칸).
  expect(taBudgetEnv(undefined)).toEqual({});
  const parsed = parseWorkOrder(JSON.stringify(fullWorkOrder));
  if (!parsed.ok) throw new Error(parsed.reason);
  expect(taBudgetEnv({ ...parsed.order, budget: 'time=7200s usd=1' })).toEqual({});
  expect(taBudgetEnv({ ...parsed.order, budget: '시간 4h' })).toEqual({});
});

test('TA-WORK-ORDER ③ 깨진 JSON 과 칸 id 없음은 kind rejected 와 사유를 돌려준다', () => {
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'work-order-reject-capture', emit: (rec) => { if (rec.category === 'task-agent.work-order') events.push(rec); } });
  let broken: ReturnType<typeof resolveHandText>;
  let noCellId: ReturnType<typeof resolveHandText>;
  try {
    broken = resolveHandText(workOrderFile('{ "cellId": "TA-1" '));
    noCellId = resolveHandText(workOrderFile(JSON.stringify({ boundary: 'src/a.ts' })));
  } finally { off(); }
  expect(broken).toMatchObject({ kind: 'rejected', reason: expect.stringContaining('JSON 이 깨졌다') });
  expect(noCellId).toMatchObject({ kind: 'rejected', reason: '칸 id 가 없다' });
  expect(events).toContainEqual(expect.objectContaining({ event: 'rejected', data: expect.objectContaining({ cellId: null, unknownFields: [] }) }));
});

test('TA-WORK-ORDER 경로에 줄바꿈이 있어도 깨진 JSON 을 거부한다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'task-work-order-line\nbreak-'));
  const path = join(dir, 'broken.work-order.json');
  writeFileSync(path, '{ "cellId": "TA-1" ');
  expect(resolveHandText(path)).toMatchObject({
    kind: 'rejected', path, reason: expect.stringContaining('JSON 이 깨졌다'),
  });
});

test('TA-WORK-ORDER ④ md/txt 골 파일과 일반 json 은 종전대로 inlined — 지시서 검증은 .work-order.json 만', () => {
  const dir = mkdtempSync(join(tmpdir(), 'task-work-order-preserve-'));
  const goal = join(dir, 'GOAL.md');
  writeFileSync(goal, '대상 경로: a\n현재 계약: b\n');
  expect(resolveHandText(goal)).toMatchObject({ kind: 'inlined', text: '대상 경로: a\n현재 계약: b\n' });
  const plain = join(dir, 'plain.json');
  writeFileSync(plain, '{"cellId": "TA-1"}');
  expect(resolveHandText(plain)).toMatchObject({ kind: 'inlined' });
  // 없는 지시서는 파일 검증을 우회해 경로 문자열로 카드를 만들 수 없다.
  expect(resolveHandText(join(dir, 'absent.work-order.json'))).toEqual({ kind: 'rejected', path: join(dir, 'absent.work-order.json'), reason: '없다' });
  expect(resolveHandText(join(dir, 'absent.json'))).toEqual({ kind: 'unchanged', text: join(dir, 'absent.json') });
});

test('TA-WORK-ORDER parseWorkOrder — 배열·스칼라 JSON 은 칸 id 없음, 비문자열 칸은 읽을 수 있는 문자열로 채운다', () => {
  expect(parseWorkOrder('[1,2]')).toEqual({ ok: false, reason: '칸 id 가 없다' });
  expect(parseWorkOrder('42')).toEqual({ ok: false, reason: '칸 id 가 없다' });
  expect(parseWorkOrder('{}')).toEqual({ ok: false, reason: '칸 id 가 없다' });
  const parsed = parseWorkOrder(JSON.stringify({ cellId: ' C1 ', budget: 2, peers: ['a', 'b'], verdictSignal: '   ' }));
  expect(parsed).toMatchObject({ ok: true, order: { cellId: 'C1', budget: '2', peers: '["a","b"]', verdictSignal: '모름',
    unknownFields: ['lifeId', 'version', 'landBy', 'identityTags', 'priority', 'verdictSignal', 'contract', 'boundary', 'precedents', 'escalation'] } });
});

test('TA-WORK-ORDER ⑤ 선행 상태 관측 — yellow→green 으로 바뀐 격리 두 조회가 다른 상태·시각 지시서를 만든다', async () => {
  // 격리 무대: 조회마다 새 임시 디렉토리의 .work-order.json 하나(조회 시점의 상태를 적은 지시서) · 임시 task state.
  const observed = (state: string, observedAt: string) => ({
    ...fullWorkOrder,
    peers: [{ cell: 'CARD-TARGET-PATHS', state, observedAt }, { cell: 'CARD-PAIR' }],
  });
  const first = resolveHandText(workOrderFile(JSON.stringify(observed('yellow', '2026-10-20T09:00:00Z'))));
  const second = resolveHandText(workOrderFile(JSON.stringify(observed('green', '2026-10-20T09:30:00Z'))));
  expect(first.kind).toBe('work-order');
  expect(second.kind).toBe('work-order');
  if (first.kind !== 'work-order' || second.kind !== 'work-order') return;
  // 조회된 선행은 상태·시각을 보존하고, 조회하지 않은 선행은 «모름»으로 남는다.
  expect(first.order.dependencies).toEqual([
    { cell: 'CARD-TARGET-PATHS', state: 'yellow', observedAt: '2026-10-20T09:00:00Z' },
    { cell: 'CARD-PAIR', state: '모름', observedAt: '모름' },
  ]);
  expect(second.order.dependencies).toEqual([
    { cell: 'CARD-TARGET-PATHS', state: 'green', observedAt: '2026-10-20T09:30:00Z' },
    { cell: 'CARD-PAIR', state: '모름', observedAt: '모름' },
  ]);
  // 지시서 원문이 두 조회에서 서로 다르다 — 상태와 조회 시각이 그대로 실린다.
  expect(first.text).toContain('선행 상태: CARD-TARGET-PATHS=yellow (관측 2026-10-20T09:00:00Z) · CARD-PAIR=모름 (관측 모름)');
  expect(second.text).toContain('선행 상태: CARD-TARGET-PATHS=green (관측 2026-10-20T09:30:00Z) · CARD-PAIR=모름 (관측 모름)');
  expect(second.text).not.toContain('yellow');
  expect(first.text).not.toBe(second.text);
  // 생산 진입점: `tasks hand <지시서>` 가 이 원문을 카드 text 로 실어 원장에 남긴다.
  const path = statePath();
  const { lines, code } = await cli(['tasks', 'hand', workOrderFile(JSON.stringify(observed('green', '2026-10-20T09:30:00Z'))), '--json'], { taskStatePath: path });
  expect(code).toBeFalsy();
  const card = JSON.parse(lines[0]!).card as TaskCard;
  expect(card.text).toContain('선행 상태: CARD-TARGET-PATHS=green (관측 2026-10-20T09:30:00Z)');
  expect(readTaskCard(card.id, path)?.text).toBe(card.text);
});

test('TA-WORK-ORDER — tasks hand 실명령이 지시서를 카드 원장에 싣고 cardId·landBy를 보존한다', async () => {
  const path = statePath();
  const file = workOrderFile(JSON.stringify(fullWorkOrder));
  const { lines, code } = await cli(['tasks', 'hand', file, '--json'], { taskStatePath: path });
  expect(code).toBeFalsy();
  const { card, move } = JSON.parse(lines[0]!) as { card: TaskCard; move: { command: string[] } };
  const disk = JSON.parse(readFileSync(path, 'utf8')) as { tasks: Record<string, TaskCard> };
  expect(card.id).toStartWith('ta-');
  expect(Object.keys(disk.tasks)).toEqual([card.id]);
  expect(disk.tasks[card.id]?.id).toBe(card.id);
  expect(card.text.split('\n')[0]).toBe(`대상 경로: ${fullWorkOrder.boundary}`);
  expect(card.text.split('\n')[1]).toBe(`현재 계약: ${fullWorkOrder.contract}`);
  expect(disk.tasks[card.id]?.text).toContain(fullWorkOrder.landBy);
  expect(disk.tasks[card.id]?.text).toBe(card.text);
  expect(move.command.at(-1)).toBe(card.text);
});

test('TA-WORK-ORDER — 공백 있는 파일명의 지시서도 tasks hand 가 파싱해 cardId·landBy를 원장에 보존한다', async () => {
  const path = statePath();
  const file = join(mkdtempSync(join(tmpdir(), 'task-work-order-space-')), 'cell order.work-order.json');
  writeFileSync(file, JSON.stringify(fullWorkOrder));
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'work-order-space-capture', emit: (rec) => { if (rec.category === 'task-agent.work-order') events.push(rec); } });
  let result: Awaited<ReturnType<typeof cli>>;
  try { result = await cli(['tasks', 'hand', file, '--json'], { taskStatePath: path }); } finally { off(); }
  expect(result.code).toBeFalsy();
  const { card, move } = JSON.parse(result.lines[0]!) as { card: TaskCard; move: { command: string[] } };
  const stored = readTaskCard(card.id, path)!;
  expect(Object.keys(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(path).tasks)).toEqual([card.id]);
  expect(stored.id).toBe(card.id);
  expect(stored.text.split('\n')[0]).toBe(`대상 경로: ${fullWorkOrder.boundary}`);
  expect(stored.text.split('\n')[1]).toBe(`현재 계약: ${fullWorkOrder.contract}`);
  expect(stored.text).toContain(fullWorkOrder.landBy);
  expect(stored.text).toBe(card.text);
  expect(move.command.at(-1)).toBe(stored.text);
  expect(events).toContainEqual(expect.objectContaining({ event: 'parsed', data: expect.objectContaining({ cellId: fullWorkOrder.cellId, unknownFields: [] }) }));
});

test('TA-WORK-ORDER — 공백 있는 파일명의 깨진 JSON·칸 id 누락은 tasks hand 가 카드 작성 전에 거부한다', async () => {
  const path = statePath();
  const dir = mkdtempSync(join(tmpdir(), 'task-work-order-space-bad-'));
  const file = join(dir, 'bad order.work-order.json');
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'work-order-space-reject-capture', emit: (rec) => { if (rec.category === 'task-agent.work-order') events.push(rec); } });
  try {
    for (const [source, reason] of [['{ "cellId": "TA-1" ', 'JSON 이 깨졌다'], [JSON.stringify({ boundary: 'src/a.ts' }), '칸 id 가 없다']]) {
      writeFileSync(file, source);
      const { lines, code } = await cli(['tasks', 'hand', file, '--json'], { taskStatePath: path });
      expect(code).toBe(1);
      expect(lines[0]).toContain(`골 파일 ${file}: ${reason}`);
      expect(readTaskAgentState(path)).toEqual({});
    }
  } finally { off(); }
  expect(events).toHaveLength(2);
  for (const event of events) expect(event).toEqual(expect.objectContaining({ event: 'rejected', data: expect.objectContaining({ cellId: null, unknownFields: [] }) }));
});

test('TA-WORK-ORDER — 줄바꿈 있는 파일명의 유효 지시서는 보존되고 깨진 JSON 은 tasks hand 가 거부한다', async () => {
  const goodState = statePath();
  const badState = statePath();
  const dir = mkdtempSync(join(tmpdir(), 'task-work-order-line\nbreak-cli-'));
  const valid = join(dir, 'valid.work-order.json');
  const invalid = join(dir, 'invalid.work-order.json');
  writeFileSync(valid, JSON.stringify(fullWorkOrder));
  const handed = await cli(['tasks', 'hand', valid, '--json'], { taskStatePath: goodState });
  expect(handed.code).toBeFalsy();
  const { card } = JSON.parse(handed.lines[0]!) as { card: TaskCard };
  expect(readTaskCard(card.id, goodState)).toMatchObject({ id: card.id, text: expect.stringContaining(fullWorkOrder.landBy) });

  writeFileSync(invalid, '{ "cellId": "TA-1" ');
  const rejected = await cli(['tasks', 'hand', invalid, '--json'], { taskStatePath: badState });
  expect(rejected.code).toBe(1);
  expect(rejected.lines[0]).toContain('JSON 이 깨졌다');
  expect(readTaskAgentState(badState)).toEqual({});
});

test('TA-WORK-ORDER — 명시적으로 적힌 «모름»은 누락 필드가 아니다', () => {
  const parsed = parseWorkOrder(JSON.stringify({ ...fullWorkOrder, budget: '모름' }));
  expect(parsed).toMatchObject({ ok: true, order: { budget: '모름', unknownFields: [] } });
});

test('TA-WORK-ORDER — 없는 지시서 CLI 입력은 카드 기록 전에 거부한다', async () => {
  const path = statePath();
  const missing = join(mkdtempSync(join(tmpdir(), 'task-work-order-missing-')), 'absent.work-order.json');
  const events: Array<{ category: string; event: string; data?: unknown }> = [];
  const off = debug.registerSink({ name: 'work-order-missing-capture', emit: (rec) => { if (rec.category === 'task-agent.work-order') events.push(rec); } });
  let lines: string[];
  let code: number | string | undefined;
  try { ({ lines, code } = await cli(['tasks', 'hand', missing, '--json'], { taskStatePath: path })); } finally { off(); }
  expect(code).toBe(1);
  expect(lines).toEqual([`골 파일 ${missing}: 없다`]);
  expect(readTaskAgentState(path)).toEqual({});
  expect(events).toContainEqual(expect.objectContaining({ event: 'rejected', data: expect.objectContaining({ cellId: null, unknownFields: [] }) }));
});

test('TA-WORK-ORDER — 깨진 지시서 CLI 입력은 카드 기록 전에 거부한다', async () => {
  const path = statePath();
  const file = workOrderFile('{ "cellId": "TA-1" ');
  const { lines, code } = await cli(['tasks', 'hand', file, '--json'], { taskStatePath: path });
  expect(code).toBe(1);
  expect(lines[0]).toContain('JSON 이 깨졌다');
  expect(readTaskAgentState(path)).toEqual({});
});

test('abandonedDraftReleaseNote — failed 카드 ⊕ PR 있으면 그 PR 의 처리 끝 문면', () => {
  const at = new Date('2026-10-17T03:00:00Z');
  const card: TaskCard = { id: 'ta-one', text: 'draft', createdAt: '2026-10-10T00:00:00Z',
    status: 'failed', history: [], pr: { number: 19 } };
  expect(abandonedDraftReleaseNote(card, at)).toEqual({ pr: 19, body: draftReleaseComment(at, 'ta-one 포기 경로 — 자동') });
  expect(abandonedDraftReleaseNote(card, at)?.body).toBe(`🔧 처리 끝 — 2026-10-17T03:00:00.000Z · ta-one 포기 경로 — 자동`);
});

test('abandonedDraftReleaseNote — launch-failed 카드 ⊕ PR 있으면 그 PR 의 처리 끝 문면', () => {
  const at = new Date('2026-10-17T03:00:00Z');
  const card: TaskCard = { id: 'ta-two', text: 'draft', createdAt: '2026-10-10T00:00:00Z',
    status: 'launch-failed', history: [], pr: 42 };
  expect(abandonedDraftReleaseNote(card, at)).toEqual({ pr: 42, body: draftReleaseComment(at, 'ta-two 포기 경로 — 자동') });
  expect(abandonedDraftReleaseNote(card, at)?.body).toBe(`🔧 처리 끝 — 2026-10-17T03:00:00.000Z · ta-two 포기 경로 — 자동`);
});

test('abandonedDraftReleaseNote — launched · handed 는 null', () => {
  const at = new Date('2026-10-17T03:00:00Z');
  for (const status of ['launched', 'handed'] as const) {
    const card: TaskCard = { id: 'ta-three', text: 'draft', createdAt: '2026-10-10T00:00:00Z',
      status, history: [], pr: { number: 19 } };
    expect(abandonedDraftReleaseNote(card, at)).toBeNull();
  }
});

test('abandonedDraftReleaseNote — PR 없는 포기 카드는 null', () => {
  const at = new Date('2026-10-17T03:00:00Z');
  for (const status of ['failed', 'launch-failed'] as const) {
    const card: TaskCard = { id: 'ta-four', text: 'draft', createdAt: '2026-10-10T00:00:00Z',
      status, history: [] };
    expect(abandonedDraftReleaseNote(card, at)).toBeNull();
  }
});

// DRAFT-CLAIM-AUTO-2-FU — draft 재claim 방지 · 만료 재claim · 손 수확 claim 을 «생산 진입점 handDraftClaim» 로 왕복시킨다:
// 관측 포트(gh)가 관측한 PR 정보를 돌려주면 배선이 draftClaim 을 «조립해» handTask 에 넘긴다 — 시험은 포트만 몽크한다(draftClaim 직접 주입 금지).
// 무대: mock 시나리오(격리 임시 상태 파일 = 카드 원장 + 주입 리뷰 러너) — 실 gh 호출은 하지 않는다.
const DRAFT_NOW = new Date('2026-10-17T03:00:00.000Z');
const DRAFT_HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

function draftOwnerCard(id: string, overrides: Partial<TaskCard> = {}): TaskCard {
  return { id, text: 'draft', createdAt: '2026-10-10T00:00:00Z', status: 'launched', history: [],
    seat: 'UX', runId: `run-${id}`, pr: { number: 19 }, ...overrides };
}

function draftReview(stdout: Record<string, unknown>, exitCode: number | null = 0): () => Promise<{ stdout: string; exitCode: number | null }> {
  return async () => ({ stdout: JSON.stringify(stdout), exitCode });
}

/** 생산 배선이 쓸 gh 포트의 가짜 — 관측(라벨·갱신 시각)을 정해 주고 게시를 posted 에 기록한다. */
function draftGhPorts(observed: { labels?: string[]; updatedAt?: string }, posted: string[] = []): DraftClaimGhPorts {
  return {
    observePr: async () => ({ labels: observed.labels ?? ['elanous:running'], ...(observed.updatedAt !== undefined ? { updatedAt: observed.updatedAt } : {}) }),
    postComment: async (pr: number, body: string) => {
      const where = `comment-${pr}-${posted.length + 1}`;
      posted.push(`${where}: ${body}`);
      return where;
    },
  };
}

test('DRAFT-CLAIM-AUTO-2-FU — 같은 PR 을 두 카드가 쥐고 있으면 생산 배선이 claim 을 거부하고 카드를 쓰지 않는다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-a'), draftOwnerCard('ta-owner-b')]);
  const posted: string[] = [];
  let thrown: unknown;
  try {
    await handDraftClaim({ id: 'ta-draft-dup', text: 'draft #19 회수', statePath: path, now: () => DRAFT_NOW,
      pr: 19, gh: draftGhPorts({ updatedAt: '2026-10-17T02:30:00.000Z' }, posted) });
  } catch (error) { thrown = error; }
  expect(thrown).toBeInstanceOf(TaskDraftClaimRejectedError);
  expect((thrown as Error).message).toContain('duplicate-claim: ta-owner-a, ta-owner-b');
  expect(readTaskCard('ta-draft-dup', path)).toBeUndefined();
  expect(posted).toEqual([]);
});

test('DRAFT-CLAIM-AUTO-2-FU — 살아 있는 claim 을 다른 카드가 쥐고 있으면 생산 배선이 재claim 을 거부한다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-live')]);
  const posted: string[] = [];
  const gh = draftGhPorts({ updatedAt: '2026-10-17T02:30:00.000Z' }, posted);
  await expect(handDraftClaim({ id: 'ta-draft-busy', text: 'draft #19 회수', statePath: path, now: () => DRAFT_NOW,
    pr: 19, gh })).rejects.toThrow(TaskDraftClaimRejectedError);
  expect(readTaskCard('ta-draft-busy', path)).toBeUndefined();
  expect(posted).toEqual([]);
  // 같은 카드가 «자기» claim 을 다시 잡는 것은 중복이 아니다. shadow 는 외부 댓글을 게시하지 않는다.
  const same = await handDraftClaim({ id: 'ta-owner-live', text: 'draft #19 회수', statePath: path, seat: 'UX', now: () => DRAFT_NOW,
    pr: 19, gh });
  expect(same.card.draftClaim).toMatchObject({ pr: 19, reclaim: false, body: `🔧 처리 중 — owner UX · 2026-10-17T03:00:00.000Z` });
  expect(posted).toEqual([]);
});

test('DRAFT-CLAIM-AUTO-2-FU — 만료된 claim 은 재claim 문면을 기록하며 shadow 에서는 댓글을 게시하지 않는다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-old')]);
  const posted: string[] = [];
  const { card } = await handDraftClaim({ id: 'ta-draft-reclaim', text: 'draft #19 회수', statePath: path, seat: 'UX', now: () => DRAFT_NOW,
    pr: 19, gh: draftGhPorts({ updatedAt: '2026-10-16T12:00:00.000Z' }, posted) });
  expect(card.draftClaim).toEqual({
    pr: 19, at: '2026-10-17T03:00:00.000Z', reclaim: true, ownerId: 'ta-owner-old', mode: 'shadow',
    body: '🔧 처리 중 — owner UX · 2026-10-17T03:00:00.000Z · 만료 claim 재claim — 자동',
  });
  expect(posted).toEqual([]);
  expect(readTaskCard('ta-draft-reclaim', path)?.draftClaim?.postedTo).toBeUndefined();
});

test('DRAFT-CLAIM-AUTO-2-FU — 손 수확이 머리를 확정하지 못하면 생산 배선은 claim 문면을 만들지 않고 사유만 남긴다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-stale')]);
  const posted: string[] = [];
  const { card } = await handDraftClaim({ id: 'ta-draft-stale', text: 'draft #19 회수', statePath: path, now: () => DRAFT_NOW,
    pr: 19, gh: draftGhPorts({ updatedAt: '2026-10-16T12:00:00.000Z' }, posted),
    harvest: { expectedHead: DRAFT_HEAD, invokeReview: draftReview({
      pr: 19, reviewed: true, headCommit: DRAFT_HEAD, currentHeadCommit: 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      verdict: 'pass', mustFix: [],
    }) } });
  expect(card.draftClaim).toEqual({ pr: 19, at: '2026-10-17T03:00:00.000Z', reclaim: false,
    harvest: { outcome: 'needs-human', reason: 'review head is stale or differs from expected head' } });
  expect(card.draftClaim?.body).toBeUndefined();
  expect(card.draftClaim?.ownerId).toBeUndefined();
  expect(posted).toEqual([]);
  expect(readTaskCard('ta-draft-stale', path)?.draftClaim).toEqual(card.draftClaim);
});

test('DRAFT-CLAIM-AUTO-2-FU — 손 수확이 머리를 확정하면 만료 claim 을 수확 증거와 함께 기록한다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-harvest')]);
  const invoked: Array<{ pr: string; intent: string }> = [];
  const posted: string[] = [];
  const { card } = await handDraftClaim({ id: 'ta-draft-harvest', text: 'draft #19 수확', statePath: path, seat: 'UX', now: () => DRAFT_NOW,
    pr: 19, gh: draftGhPorts({ updatedAt: '2026-10-16T12:00:00.000Z' }, posted),
    harvest: { expectedHead: DRAFT_HEAD, reviewIntent: 'draft #19 수확',
      invokeReview: async (args) => {
        invoked.push(args);
        return { stdout: JSON.stringify({ pr: 19, reviewed: true, headCommit: DRAFT_HEAD, currentHeadCommit: DRAFT_HEAD,
          verdict: 'pass', mustFix: [] }), exitCode: 0 };
      } } });
  expect(invoked).toEqual([{ pr: '19', intent: 'draft #19 수확' }]);
  expect(card.draftClaim).toEqual({
    pr: 19, at: '2026-10-17T03:00:00.000Z', reclaim: true, ownerId: 'ta-owner-harvest', mode: 'shadow',
    body: '🔧 처리 중 — owner UX · 2026-10-17T03:00:00.000Z · 만료 claim 재claim — 자동',
    harvest: { outcome: 'done', headCommit: DRAFT_HEAD },
  });
  expect(posted).toEqual([]);
});

test('DRAFT-CLAIM-AUTO-2-FU — draftClaim 을 안 주면 손은 종전과 똑같이 claim 없이 카드를 쓴다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-plain')]);
  const { card } = await handTask({ id: 'ta-draft-plain', text: 'draft 회수 없는 손', statePath: path, now: () => DRAFT_NOW });
  expect(card.draftClaim).toBeUndefined();
  expect('draftClaim' in (readTaskCard('ta-draft-plain', path) ?? {})).toBe(false);
});

test('DRAFT-CLAIM-AUTO-2-FU — 연속된 손 호출이 «같은» draft 를 다시 claim 하지 못한다(카드에 남은 claim 기록 가드)', async () => {
  const path = statePath();
  writeTaskCards(path, []);
  const posted: string[] = [];
  const gh = draftGhPorts({ labels: ['elanous:harvestable'] }, posted);
  // 생산 경로: live 손이 claim 을 예약하고 게시한다.
  const first = await handDraftClaim({ id: 'ta-draft-first', text: 'draft #19 회수', statePath: path, seat: 'UX', now: () => DRAFT_NOW,
    pr: 19, gh, live: true, launcher: (_args, _cwd, context) => ({ runId: context!.runId }) });
  expect(first.card.draftClaim).toMatchObject({ pr: 19, reclaim: false, mode: 'live', postedTo: 'comment-19-1' });
  expect(posted).toHaveLength(1);
  // 같은 draft 를 «다른» 카드가 다시 claim 하면 살아 있는 claim 기록이 거부한다 — 댓글도 두 번 게시하지 않는다.
  let thrown: unknown;
  try {
    await handDraftClaim({ id: 'ta-draft-second', text: 'draft #19 회수', statePath: path, seat: 'UX', now: () => DRAFT_NOW,
      pr: 19, gh });
  } catch (error) { thrown = error; }
  expect(thrown).toBeInstanceOf(TaskDraftClaimRejectedError);
  expect((thrown as Error).message).toContain('duplicate-claim: 카드 ta-draft-first 가 PR #19 의 claim 기록을 쥐고 있다');
  expect(readTaskCard('ta-draft-second', path)).toBeUndefined();
  expect(posted).toHaveLength(1);
});

// DRAFT-CLAIM-AUTO-2-FU — 생산 배선 CLI 왕복: `tasks hand --draft-claim <pr>` 인자에서 handDraftClaim → handTask →
// resolveHandDraftClaim → runHarvestUnit 까지 «생산 호출 경로»로 지나간다. 시험은 gh·리뷰 포트만 몽크한다 —
// draftClaim·harvest 를 직접 주입하지 않는다(배선이 관측한 PR 정보로 조립한다).
const STALE_HEAD = 'b1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

/** 생산 배선 CLI 왕복이 쓸 gh·리뷰 포트의 가짜 — 관측(머리)·게시·리뷰 러너를 정해 주고 호출을 seen 에 기록한다. */
function draftCliGhPorts(observed: { head?: string; review?: { headCommit: string; currentHeadCommit: string } }, seen: { invoked: Array<{ pr: string; intent: string }>; posted: string[] }): DraftClaimGhPorts {
  return {
    observePr: async () => ({ labels: ['elanous:harvestable'], ...(observed.head !== undefined ? { head: observed.head } : {}) }),
    postComment: async (pr: number, body: string) => {
      const where = `comment-${pr}-${seen.posted.length + 1}`;
      seen.posted.push(`${where}: ${body}`);
      return where;
    },
    ...(observed.review !== undefined ? { runReview: async (args: { pr: string; intent: string }) => {
      seen.invoked.push(args);
      return { stdout: JSON.stringify({ pr: 19, reviewed: true, headCommit: observed.review!.headCommit,
        currentHeadCommit: observed.review!.currentHeadCommit, verdict: 'pass', mustFix: [] }), exitCode: 0 };
    } } : {}),
  };
}

test('DRAFT-CLAIM-AUTO-2-FU — 생산 배선 CLI 왕복: --draft-claim 은 관측한 머리로 손 수확을 조립해 리뷰를 부르고 두 번째 claim 은 거부한다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-cli')]);
  const seen = { invoked: [] as Array<{ pr: string; intent: string }>, posted: [] as string[] };
  const gh = draftCliGhPorts({ head: DRAFT_HEAD, review: { headCommit: DRAFT_HEAD, currentHeadCommit: DRAFT_HEAD } }, seen);
  // ① 첫 손 — CLI 인자 → handDraftClaim → handTask: 관측한 PR 정보로 손 수확(expectedHead ⊕ 리뷰 러너)이 조립된다.
  const first = await cli(['task', 'hand', 'draft #19 수확', '--seat', 'UX', '--draft-claim', '19', '--live', '--json'], {
    taskStatePath: path, draftClaimGh: gh,
    taskLauncher: (_args, _cwd, context) => ({ runId: context!.runId }),
  });
  expect(first.code ?? 0).toBe(0);
  const firstCard = (JSON.parse(first.lines[0]!) as { card: TaskCard }).card;
  expect(seen.invoked).toEqual([{ pr: '19', intent: 'draft #19 수확' }]);
  expect(firstCard.draftClaim).toMatchObject({ pr: 19, reclaim: false, ownerId: 'ta-owner-cli',
    postedTo: 'comment-19-1', harvest: { outcome: 'done', headCommit: DRAFT_HEAD } });
  expect(firstCard.draftClaim?.body).toContain('🔧 처리 중 — owner UX');
  expect(seen.posted).toEqual([`comment-19-1: ${firstCard.draftClaim?.body}`]);
  expect(readTaskCard(firstCard.id, path)?.draftClaim).toEqual(firstCard.draftClaim);
  // ② 두 번째 손 — 같은 draft 를 다른 카드가 다시 잡으면 카드를 쓰기 «전»에 거부한다(댓글도 두 번 게시하지 않는다).
  const second = await cli(['task', 'hand', 'draft #19 재수확', '--seat', 'UX', '--draft-claim', '19', '--json'], { taskStatePath: path, draftClaimGh: gh });
  expect(second.code).toBe(1);
  expect(second.lines.join('\n')).toContain(`duplicate-claim: 카드 ${firstCard.id} 가 PR #19 의 claim 기록을 쥐고 있다`);
  expect(seen.invoked.map((entry) => entry.pr)).toEqual(['19', '19']); // 수확(리뷰)은 돌고 claim 판정에서 막힌다
  expect(seen.posted).toHaveLength(1);
  expect(Object.keys(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(path).tasks)).toEqual(['ta-owner-cli', firstCard.id]);
});

test('DRAFT-CLAIM-AUTO-2-FU — 생산 배선 CLI: 관측한 머리와 리뷰 머리가 어긋나면 수확이 성립하지 않아 claim 문면·PR 댓글이 없다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-cli-stale')]);
  const seen = { invoked: [] as Array<{ pr: string; intent: string }>, posted: [] as string[] };
  const gh = draftCliGhPorts({ head: DRAFT_HEAD, review: { headCommit: DRAFT_HEAD, currentHeadCommit: STALE_HEAD } }, seen);
  const hand = await cli(['task', 'hand', 'draft #19 수확', '--seat', 'UX', '--draft-claim', '19', '--json'], { taskStatePath: path, draftClaimGh: gh });
  expect(hand.code ?? 0).toBe(0);
  const card = (JSON.parse(hand.lines[0]!) as { card: TaskCard }).card;
  expect(seen.invoked).toEqual([{ pr: '19', intent: 'draft #19 수확' }]);
  expect(card.draftClaim).toMatchObject({ pr: 19, reclaim: false,
    harvest: { outcome: 'needs-human', reason: 'review head is stale or differs from expected head' } });
  expect(card.draftClaim?.body).toBeUndefined();
  expect(card.draftClaim?.postedTo).toBeUndefined();
  expect(seen.posted).toEqual([]);
  expect(readTaskCard(card.id, path)?.draftClaim).toEqual(card.draftClaim);
});

test('DRAFT-CLAIM-AUTO-2-FU — 생산 배선 CLI: 리뷰 러너가 없는 포트는 수확 없이 claim 문면만 shadow 카드에 기록한다', async () => {
  const path = statePath();
  writeTaskCards(path, [draftOwnerCard('ta-owner-cli-plain')]);
  const seen = { invoked: [] as Array<{ pr: string; intent: string }>, posted: [] as string[] };
  const gh = draftCliGhPorts({ head: DRAFT_HEAD }, seen);
  const hand = await cli(['task', 'hand', 'draft #19 회수', '--seat', 'UX', '--draft-claim', '19', '--json'], { taskStatePath: path, draftClaimGh: gh });
  expect(hand.code ?? 0).toBe(0);
  const card = (JSON.parse(hand.lines[0]!) as { card: TaskCard }).card;
  expect(seen.invoked).toEqual([]);
  expect(card.draftClaim).toMatchObject({ pr: 19, reclaim: false, ownerId: 'ta-owner-cli-plain' });
  expect(card.draftClaim?.harvest).toBeUndefined();
  expect(seen.posted).toEqual([]);
});

test('DRAFT-CLAIM-AUTO-2-FU — live 는 카드 기록 뒤에만 PR 댓글을 게시한다', async () => {
  const path = statePath();
  const posted: string[] = [];
  const gh = draftGhPorts({ labels: ['elanous:harvestable'] }, posted);
  const result = await handDraftClaim({ id: 'ta-draft-live', text: 'draft #19 회수', statePath: path,
    now: () => DRAFT_NOW, pr: 19, gh, live: true,
    launcher: (_args, _cwd, context) => ({ runId: context!.runId }) });
  expect(result.card.draftClaim?.postedTo).toBe('comment-19-1');
  expect(readTaskCard(result.card.id, path)?.draftClaim?.postedTo).toBe('comment-19-1');
  expect(posted).toHaveLength(1);
});

test('DRAFT-CLAIM-AUTO-2-FU — 동시 두 손은 한 PR 을 하나만 claim 한다', async () => {
  const path = statePath();
  const gh = draftGhPorts({ labels: ['elanous:harvestable'] });
  const results = await Promise.allSettled(['ta-draft-race-a', 'ta-draft-race-b'].map((id) =>
    handDraftClaim({ id, text: 'draft #19 회수', statePath: path, now: () => DRAFT_NOW, pr: 19, gh,
      live: true, launcher: (_args, _cwd, context) => ({ runId: context!.runId }) })));
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
  const cards = Object.values(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(path).tasks);
  expect(cards.filter((card) => card.draftClaim?.body !== undefined)).toHaveLength(1);
});

test('DRAFT-CLAIM-AUTO-2-FU — shadow 기록은 뒤이은 live claim 을 막지 않는다', async () => {
  const path = statePath();
  const gh = draftGhPorts({ labels: ['elanous:harvestable'] });
  const shadow = await handDraftClaim({ id: 'ta-shadow-claim', text: 'draft #19 회수', statePath: path,
    now: () => DRAFT_NOW, pr: 19, gh, cardFields: { pr: 19, goalId: 'goal-x' } });
  expect(shadow.card.draftClaim?.mode).toBe('shadow');
  expect(readTaskCard(shadow.card.id, path)).toMatchObject({ pr: 19, goalId: 'goal-x' });
  const live = await handDraftClaim({ id: 'ta-live-after-shadow', text: 'draft #19 회수', statePath: path,
    now: () => DRAFT_NOW, pr: 19, gh, live: true,
    launcher: (_args, _cwd, context) => ({ runId: context!.runId }) });
  expect(live.card.draftClaim?.mode).toBe('live');
  expect(live.card.draftClaim?.postedTo).toBe('comment-19-1');
});

test('DRAFT-CLAIM-AUTO-2-FU — 댓글 게시 실패는 live 예약을 풀어 다음 손이 다시 잡게 한다', async () => {
  const path = statePath();
  const gh = draftGhPorts({ labels: ['elanous:harvestable'] });
  gh.postComment = async () => { throw new Error('comment unavailable'); };
  await expect(handDraftClaim({ id: 'ta-post-fail', text: 'draft #19 회수', statePath: path,
    now: () => DRAFT_NOW, pr: 19, gh, live: true,
    launcher: (_args, _cwd, context) => ({ runId: context!.runId }) })).rejects.toThrow('comment unavailable');
  expect(readTaskCard('ta-post-fail', path)?.draftClaim?.body).toBeUndefined();
  const retry = await handDraftClaim({ id: 'ta-post-retry', text: 'draft #19 회수', statePath: path,
    now: () => DRAFT_NOW, pr: 19, gh });
  expect(retry.card.draftClaim?.body).toContain('처리 중');
});

// ── TIER-SPLIT-BEFORE-LAUNCH (0.2.35 P0) — 상·특 hand 는 분해해 중 이하 조각으로 발사한다 ──
import { decomposeToTierSizedSlices } from '../self-implement/goal-author-decompose.js';
import { composeSliceHandText, DEFAULT_TIER_SIZED_DECOMPOSE, handTaskWithTierSplit, planTierSplit, type TierSizedDecompose, type SizedSlice } from './tier-split.js';

function tierSplitHarness(decompose?: TierSizedDecompose | 'unwired') {
  const path = statePath();
  const calls: string[][] = [];
  const decomposeCalls: string[] = [];
  const records: Array<Record<string, unknown>> = [];
  const off = debug.registerSink({ name: `tier-split-${Math.random()}`, emit: (rec) => {
    if (rec.category === 'task-agent.hand' && rec.event === 'tier-split') records.push(rec.data as Record<string, unknown>);
  } });
  const deps: Parameters<typeof registerTasksCommands>[1] = {
    taskStatePath: path,
    taskLauncher: (args, _cwd, context) => { calls.push(args); return { runId: context!.runId }; },
    ...(decompose === 'unwired' ? {} : { tierSizedDecompose: decompose
      ? async (goal: string, opts?: { signal?: AbortSignal }) => { decomposeCalls.push(goal); return decompose(goal, opts); }
      : undefined }),
  };
  return { path, calls, decomposeCalls, records, off, deps };
}

const slice = (name: string, tier: SizedSlice['tier'], extra: Partial<SizedSlice> = {}): SizedSlice =>
  ({ goal: liveGoal(`대상 경로: src/${name}.ts\n${name} 조각`), files: 1, behaviours: 1, newFiles: 0, tier, ...extra });

test('TIER-SPLIT planTierSplit: 분해 뒤 남은 상 조각은 재분할 횟수와 무관하게 auto 발사', () => {
  expect(planTierSplit({ ok: true, redecomposed: 0, slices: [slice('a', '중'), slice('b', '하')] })).toMatchObject({ kind: 'split' });
  expect(planTierSplit({ ok: true, redecomposed: 2, slices: [slice('a', '상')] })).toMatchObject({ kind: 'split', slices: [{ unavoidable: 'auto' }] });
  expect(planTierSplit({ ok: true, redecomposed: 2, slices: [slice('a', '상', { unavoidable: '한 트랜잭션 경계' })] })).toMatchObject({ kind: 'split' });
  expect(planTierSplit({ ok: true, redecomposed: 0, slices: [slice('a', '상', { unavoidable: '한 트랜잭션 경계' })] })).toMatchObject({ kind: 'split' });
  expect(planTierSplit({ ok: true, redecomposed: 0, slices: [slice('a', '중'), slice('b', '상')] })).toMatchObject({ kind: 'split', slices: [{}, { unavoidable: 'auto' }] });
  expect(planTierSplit({ ok: false, reason: 'llm-timeout' })).toEqual({ kind: 'blocked', reason: 'decompose-failed: llm-timeout' });
  expect(planTierSplit({ ok: true, redecomposed: 0, slices: [] })).toEqual({ kind: 'blocked', reason: 'no-slices' });
  expect(planTierSplit({ ok: true, redecomposed: 0, slices: [{ ...slice('a', '중'), tier: '특' as never }] })).toMatchObject({ kind: 'blocked' });
  expect(DEFAULT_TIER_SIZED_DECOMPOSE).toBe(decomposeToTierSizedSlices);
});

test('TIER-SPLIT accepts a remaining high slice as unavoidable=auto without requiring two resplits', () => {
  expect(planTierSplit({ ok: true, redecomposed: 1, slices: [slice('still-high', '상')] }))
    .toMatchObject({ kind: 'split', slices: [{ tier: '상', unavoidable: 'auto' }] });
});

test('TIER-SPLIT launches a remaining high slice as unavoidable=auto without waiting for two resplits', async () => {
  const h = tierSplitHarness();
  const base = { text: liveGoal('대상 경로: src/a.ts · src/b.ts\n상 덩어리'), tier: '상' as const,
    live: true, statePath: h.path, launcher: h.deps.taskLauncher! };
  try {
    const dispatched = await handTaskWithTierSplit({ ...base, decompose: async () => ({ ok: true, redecomposed: 0, slices: [
      slice('a', '중'), slice('b', '상'),
    ] }) });
    expect(dispatched.kind).toBe('split');
    if (dispatched.kind === 'split') {
      expect(dispatched.slices).toHaveLength(2);
      expect(dispatched.slices[1]?.slice.tier).toBe('상');
      expect(dispatched.slices[1]?.result?.launched).toBe(true);
      expect(dispatched.slices[1]?.result?.card.tier).toBe('상');
      expect(dispatched.slices[1]?.result?.card.tierSplit?.unavoidable).toBe('auto');
    }
    expect(h.calls).toHaveLength(2);
    expect(h.records.at(-1)).toMatchObject({ outcome: 'split', redecomposed: 0, unavoidable: ['auto'], unavoidableCount: 1, highSlices: 1 });
    await handTaskWithTierSplit({ ...base, decompose: async () => ({ ok: false, reason: 'llm-timeout' }) });
    expect(h.records.at(-1)).toMatchObject({ outcome: 'blocked', reason: 'decompose-failed: llm-timeout' });
    await handTaskWithTierSplit({ ...base, decompose: undefined });
    expect(h.records.at(-1)).toMatchObject({ outcome: 'whole', totalSlices: 0, highSlices: 0,
      unavoidableCount: 0, unavoidableReasons: [], countScope: 'accepted-slices' });
  } finally { h.off(); }
});

test('TIER-SPLIT decomposer receives the same absolute project target as handTask', async () => {
  const h = tierSplitHarness();
  let decomposedRoot: string | undefined;
  try {
    const out = await handTaskWithTierSplit({ text: liveGoal('대상 경로: src/a.ts\n상 덩어리'), tier: '상', live: true,
      project: { id: 'repo', target: 'src' }, statePath: h.path, launcher: h.deps.taskLauncher!,
      decompose: async (_goal, opts) => {
        decomposedRoot = opts?.repositoryRoot;
        return { ok: false, reason: 'fixture-stop-before-launch' };
      } });
    expect(out.kind).toBe('blocked');
    if (out.kind !== 'blocked') return;
    expect(decomposedRoot).toBe(resolve('src'));
    expect(out.result.card.project?.target).toBe(decomposedRoot);
    expect(h.calls).toHaveLength(0);
  } finally { h.off(); }
});

test('TIER-SPLIT without a project leaves target device inventory unmeasured', async () => {
  const h = tierSplitHarness();
  let decomposedRoot: string | undefined = 'not-called';
  try {
    const out = await handTaskWithTierSplit({ text: liveGoal('대상 경로: src/a.ts\n상 덩어리'), tier: '상', live: true,
      statePath: h.path, launcher: h.deps.taskLauncher!,
      decompose: async (_goal, opts) => {
        decomposedRoot = opts?.repositoryRoot;
        return { ok: false, reason: 'fixture-stop-before-launch' };
      } });
    expect(out.kind).toBe('blocked');
    expect(decomposedRoot).toBeUndefined();
    expect(h.calls).toHaveLength(0);
  } finally { h.off(); }
});

test('DEVICE-FIRST tier split launches only the device test and records a landing dependency for features', async () => {
  const h = tierSplitHarness(async () => ({ ok: true, redecomposed: 0, slices: [
    slice('device', '하', { deviceFirst: 'device-test' }),
    slice('feature', '하', { deviceFirst: 'feature' }),
  ] }));
  try {
    const { lines, code } = await cli(['task', 'hand', liveGoal('대상 경로: src/device.ts · src/feature.ts\n장치 우선'), '--tier', '상', '--live', '--json'], h.deps);
    expect(code ?? 0).toBe(0);
    expect(h.calls).toHaveLength(1);
    const output = JSON.parse(lines[0]!) as { group: string; slices: Array<{ result: { card: TaskCard; launched: boolean } }> };
    const first = readTaskCard(output.slices[0]!.result.card.id, h.path)!;
    const feature = readTaskCard(output.slices[1]!.result.card.id, h.path)!;
    expect(first.status).toBe('launched');
    expect(feature).toMatchObject({ status: 'handed', mission: output.group, after: [first.id] });
    expect(nextMoveFor(feature).kind).toBe('wait');
    expect(output.slices[1]!.result.launched).toBe(false);
    expect(readTaskCard(output.group, h.path)?.pieces).toEqual([first.id, feature.id]);
  } finally { h.off(); }
});

test('TIER-HIGH-UNAVOIDABLE-MIN: 재분할 횟수와 무관하게 남은 불가피 상은 발사 가능한 종속 조각이 된다', async () => {
  const h = tierSplitHarness();
  try {
    const out = await handTaskWithTierSplit({ text: liveGoal('대상 경로: src/device.ts · src/feature.ts\n장치 우선'), tier: '상', live: true,
      statePath: h.path, launcher: h.deps.taskLauncher!,
      decompose: async () => ({ ok: true, redecomposed: 0, slices: [
        slice('device', '하', { deviceFirst: 'device-test' }),
        slice('feature', '상', { deviceFirst: 'feature', unavoidable: '한 트랜잭션 경계' }),
        slice('feature2', '중', { deviceFirst: 'feature' }),
      ] }) });
    expect(out.kind).toBe('split');
    if (out.kind === 'split') {
      expect(out.slices[0]?.result?.launched).toBe(true);
      expect(out.slices[1]?.result?.launched).toBe(false);
      expect(out.slices[1]?.result?.card.tierSplit?.unavoidable).toBe('한 트랜잭션 경계');
    }
    expect(h.calls).toHaveLength(1);
    expect(h.records.at(-1)).toMatchObject({ outcome: 'device-first-deferred', blockedUntilLanded: expect.any(Array) });
  } finally { h.off(); }
});

test('DEVICE-FIRST first launch failure marks the mission failed and leaves features unlaunched', async () => {
  const h = tierSplitHarness();
  try {
    const out = await handTaskWithTierSplit({ text: liveGoal('대상 경로: src/device.ts · src/feature.ts\n장치 우선'), tier: '상', live: true,
      statePath: h.path, launcher: () => { throw new Error('fixture launch failed'); },
      decompose: async () => ({ ok: true, redecomposed: 0, slices: [
        slice('device', '하', { deviceFirst: 'device-test' }),
        slice('feature', '하', { deviceFirst: 'feature' }),
      ] }) });
    expect(out.kind).toBe('split');
    if (out.kind !== 'split') return;
    const mission = readTaskCard(out.group, h.path)!;
    const feature = readTaskCard(mission.pieces![1]!, h.path)!;
    expect(mission.status).toBe('failed');
    expect(mission.history.at(-1)?.event).toBe('device-first-launch-failed');
    expect(feature).toMatchObject({ status: 'handed', after: [mission.pieces![0]!] });
    expect(out.slices[1]?.result?.launched).toBe(false);
  } finally { h.off(); }
});

test('DEVICE-FIRST invalid stage remains blocked with reason even when composition is unavailable', async () => {
  for (const [name, slices, reason] of [
    ['missing', [slice('feature', '하', { deviceFirst: 'feature' })], 'device-first-stage-missing'],
    ['misordered', [slice('feature', '하', { deviceFirst: 'feature' }), slice('device', '하', { deviceFirst: 'device-test' })], 'device-first-order-invalid'],
  ] as const) {
    const h = tierSplitHarness();
    try {
      const out = await handTaskWithTierSplit({ text: liveGoal(`대상 경로: src/${name}.ts\n장치 우선`), tier: '상', live: true,
        statePath: h.path, launcher: h.deps.taskLauncher!, compositionRoot: join(mkdtempSync(join(tmpdir(), 'missing-composition-')), 'absent'),
        decompose: async () => ({ ok: true, redecomposed: 0, slices: [...slices] }) });
      expect(out).toMatchObject({ kind: 'blocked', reason, result: { launched: false, card: { status: 'failed' } } });
      if (out.kind === 'blocked') expect(out.result.card.history.at(-1)?.detail).toContain(reason);
      expect(h.calls).toHaveLength(0);
    } finally { h.off(); }
  }
});

test('DEVICE-FIRST blocked live hand records the tier failure before goal boundary preflight', async () => {
  const h = tierSplitHarness();
  try {
    const out = await handTask({ text: '대상 경로: src/device.ts\n장치 우선', completion: 'code-pr', live: true,
      statePath: h.path, launcher: h.deps.taskLauncher!, preflightGoalDoneBoundary: true,
      tierSplitBlocked: 'device-first-stage-missing' });
    expect(out.launched).toBe(false);
    expect(out.card.status).toBe('failed');
    expect(out.card.history.at(-1)?.detail).toContain('device-first-stage-missing');
    expect(out.card.history[0]?.event).toBe('tier-split-failed');
    expect(out.card.composition?.file).toBe('graphs/work/code-pr.yaml');
    expect(out.move.kind).toBe('wait');
    expect(h.calls).toHaveLength(0);
  } finally { h.off(); }
});

test('DEVICE-FIRST feature launch waits for the device PR to merge', async () => {
  const h = tierSplitHarness(async () => ({ ok: true, redecomposed: 0, slices: [
    slice('device', '하', { deviceFirst: 'device-test' }),
    slice('feature', '하', { deviceFirst: 'feature' }),
  ] }));
  try {
    const pin = 'classify={"provider":"openrouter","model":"openrouter/z-ai/glm-5.3"}';
    const { lines, code } = await cli(['task', 'hand', liveGoal('대상 경로: src/device.ts · src/feature.ts\n장치 우선'), '--tier', '상', '--role-llm', pin, '--live', '--json'], h.deps);
    expect(code ?? 0).toBe(0);
    const output = JSON.parse(lines[0]!) as { group: string; slices: Array<{ result: { card: TaskCard } }> };
    const firstId = output.slices[0]!.result.card.id;
    const featureId = output.slices[1]!.result.card.id;
    expect(readTaskCard(featureId, h.path)?.parentRoleLlm).toEqual([pin]);
    updateTaskCard(h.path, firstId, (card) => card ? { ...card, pr: 42, refSource: 'manual' } : undefined);
    const wait = await advanceMission(output.group, { live: true, statePath: h.path, runEvidence: false,
      readEvidence: async () => 'waiting', launcher: h.deps.taskLauncher });
    expect(wait.handed).toHaveLength(0);
    expect(readTaskCard(featureId, h.path)?.status).toBe('handed');
    const landed = await advanceMission(output.group, { live: true, statePath: h.path, runEvidence: false,
      readEvidence: async () => 'merged', launcher: h.deps.taskLauncher });
    expect(landed.handed).toMatchObject([{ pieceId: featureId, launched: true }]);
    expect(readTaskCard(featureId, h.path)?.status).toBe('launched');
    expect(readTaskCard(featureId, h.path)?.parentRoleLlm).toEqual([pin]);
    expect(h.calls).toHaveLength(2);
  } finally { h.off(); }
});

test('DEVICE-FIRST mission tick cannot relaunch a first card while its launcher is still running', async () => {
  const h = tierSplitHarness(async () => ({ ok: true, redecomposed: 0, slices: [
    slice('device', '하', { deviceFirst: 'device-test' }),
    slice('feature', '하', { deviceFirst: 'feature' }),
  ] }));
  let releaseLaunch!: () => void;
  let launched!: () => void;
  const launching = new Promise<void>((resolve) => { launched = resolve; });
  const release = new Promise<void>((resolve) => { releaseLaunch = resolve; });
  let calls = 0;
  h.deps.taskLauncher = async (_args, _cwd, context) => {
    calls += 1;
    launched();
    await release;
    return { runId: context!.runId };
  };
  try {
    const hand = cli(['task', 'hand', liveGoal('대상 경로: src/device.ts · src/feature.ts\n장치 우선'), '--tier', '상', '--live', '--json'], h.deps);
    await launching;
    const tasks = readTaskAgentState<{ tasks: Record<string, TaskCard> }>(h.path).tasks;
    const mission = Object.values(tasks).find((card) => card.pieces);
    expect(mission).toBeDefined();
    const tick = await advanceMission(mission!.id, { live: true, statePath: h.path, runEvidence: false,
      readEvidence: async () => 'waiting', launcher: h.deps.taskLauncher });
    expect(tick.handed).toHaveLength(0);
    expect(calls).toBe(1);
    releaseLaunch();
    await hand;
  } finally { releaseLaunch(); h.off(); }
});

test('TIER-SPLIT (a) 상 hand → 분해(중 2 · 하 1) → 조각 카드 3장을 각 tier 로 발사 ⊕ tier-split 기록', async () => {
  const h = tierSplitHarness(async () => ({ ok: true, redecomposed: 1, slices: [slice('a', '중', { files: 2, behaviours: 2 }), slice('b', '중'), slice('c', '하')] }));
  try {
    const text = liveGoal('대상 경로: src/a.ts · src/b.ts · src/c.ts\n큰 덩어리');
    const pin = 'audit={"provider":"openrouter","model":"openrouter/z-ai/glm-5.3"}';
    const { lines, code } = await cli(['task', 'hand', text, '--tier', '상', '--role-llm', pin, '--live', '--json'], h.deps);
    expect(code).toBe(0);
    expect(h.decomposeCalls).toEqual([text]);
    expect(h.calls).toHaveLength(3);
    const launchedGoals = h.calls.map((args) => String(args.at(-1)));
    expect(launchedGoals).toHaveLength(3);
    for (const goal of launchedGoals) {
      expect(goal).not.toContain('부모 수용선 몫:');
      expect(goal).toContain('완료 경계 코드: src/task-agent/task-hand.ts live hand 조건을 판정한다');
      expect(goal).toContain('완료 경계 실물: 카드가 발사 전 완료 경계를 요구한다');
      expect(goal).toContain('완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts');
    }
    const out = JSON.parse(lines[0]!) as { kind: string; group: string; slices: Array<{ result: { card: TaskCard; launched: boolean } }> };
    expect(out.kind).toBe('split');
    const cards = out.slices.map((s) => readTaskCard(s.result.card.id, h.path)!);
    expect(cards.map((card) => card.parentRoleLlm)).toEqual([[pin], [pin], [pin]]);
    expect(cards.map((c) => [c.tier, c.status, c.checklistId, c.tierSplit])).toEqual([
      ['중', 'launched', undefined, { group: out.group, fromTier: '상', index: 1, total: 3 }],
      ['중', 'launched', undefined, { group: out.group, fromTier: '상', index: 2, total: 3 }],
      ['하', 'launched', undefined, { group: out.group, fromTier: '상', index: 3, total: 3 }],
    ]);
    // 계약 칸만 가린다 — substrate·hostId 등 실행 칸 귀속은 환경(enrichDebugRecord)이 덧붙인다.
    expect(h.records).toMatchObject([{ cid: null, fromTier: '상', outcome: 'split', group: out.group,
      slices: [{ tier: '중', files: 2, behaviours: 2 }, { tier: '중', files: 1, behaviours: 1 }, { tier: '하', files: 1, behaviours: 1 }], unavoidable: [],
      countScope: 'accepted-slices', totalSlices: 3, highSlices: 0, unavoidableCount: 0, unavoidableReasons: [] }]);
  } finally { h.off(); }
});

test('TIER-SPLIT (b) 한 번의 분해 결과에 남은 상 조각은 명시 사유 없이도 발사한다', async () => {
  const h = tierSplitHarness(async () => ({ ok: true, redecomposed: 0, slices: [slice('a', '상', { unavoidable: '스키마 이전과 읽기 경로가 한 커밋이어야 한다' }), slice('b', '중')] }));
  try {
    const { lines, code } = await cli(['task', 'hand', liveGoal('특 덩어리'), '--tier', '특', '--live', '--json'], h.deps);
    expect(code).toBe(0);
    expect(h.calls).toHaveLength(2);
    expect(h.records[0]).toMatchObject({ fromTier: '특', outcome: 'split', unavoidable: ['스키마 이전과 읽기 경로가 한 커밋이어야 한다'] });
  } finally { h.off(); }
});

// ⭐ 경계 3행 골의 생산 소비자 실증 — 기본 분해기(DEFAULT_TIER_SIZED_DECOMPOSE = decomposeToTierSizedSlices)가
//   경계 분기에서 크기 메타를 만들지 못하면 ok:false(no sized slices) → 발사 0 · 카드 failed(tier-split-failed).
//   주입 분해기가 아니라 «실물 기본 seam» 을 태운다(0.2.36 회귀 반증).
test('TIER-SPLIT 경계 3행 oversized 골 → 기본 분해기 차단 카드 · 발사 0', async () => {
  const h = tierSplitHarness();
  try {
    const text = `[UX] 대시보드 로그 창이 비어 보인다 — 원인 측정과 표시 보정

관측: 로그 창이 «0건» 으로 보이지만 저장소에는 행이 있다.
요구: 표시 경로가 읽는 창과 실제 기록 창을 맞춘다.

- 완료 경계 코드: src/display/log-window.ts · src/display/log-window.test.ts
- 완료 경계 실물: 빈 상태 화면이 «0건» 대신 «창 밖 N건» 을 적는다 — 시험 무대 = fake-bin logs 창 고정.
- 완료 경계 증거 명령: bun test src/display/log-window.test.ts

보존 계약: 다른 화면의 기본 동작과 원장 형식은 지금과 같다.`;
    const out = await handTaskWithTierSplit({ text, tier: '상', live: true,
      statePath: h.path, launcher: h.deps.taskLauncher! });
    expect(out.kind).toBe('split');
    if (out.kind !== 'split') return;
    expect(out.slices).toHaveLength(1);
    expect(h.calls).toHaveLength(1);
    expect(out.slices[0]?.slice.tier).toBe('하');
    expect(h.records.at(-1)).toMatchObject({ fromTier: '상', outcome: 'split' });
  } finally { h.off(); }
});

test('TIER-SPLIT (c) 분해 뒤 남은 상 조각은 auto 사유를 붙여 발사한다', async () => {
  const h = tierSplitHarness(async () => ({ ok: true, redecomposed: 0, slices: [slice('a', '중'), slice('b', '상')] }));
  try {
    const { lines, code } = await cli(['task', 'hand', liveGoal('상 덩어리'), '--tier', '상', '--live', '--json'], h.deps);
    expect(code).toBe(0);
    expect(h.calls).toHaveLength(2);
    const output = JSON.parse(lines[0]!) as { slices: Array<{ result: { card: TaskCard; launched: boolean } }> };
    expect(output.slices[1]?.result.launched).toBe(true);
    expect(output.slices[1]?.result.card.tierSplit?.unavoidable).toBe('auto');
    expect(h.records).toMatchObject([{ cid: null, fromTier: '상', outcome: 'split', unavoidable: ['auto'],
      countScope: 'accepted-slices', totalSlices: 2, highSlices: 1, unavoidableCount: 1, unavoidableReasons: ['auto'] }]);
  } finally { h.off(); }
});

test('TIER-SPLIT (d) 분해 ok:false · throw → 발사 0 · 카드 failed ⊕ blocked 기록', async () => {
  for (const [decompose, reason] of [
    [async () => ({ ok: false as const, reason: 'llm-timeout' }), 'decompose-failed: llm-timeout'],
    [async () => { throw new Error('boom'); }, 'decompose-threw: boom'],
  ] as Array<[TierSizedDecompose, string]>) {
    const h = tierSplitHarness(decompose);
    try {
      const { lines, code } = await cli(['task', 'hand', liveGoal('상 덩어리'), '--tier', '상', '--live'], h.deps);
      expect(code).toBe(1);
      expect(h.calls).toEqual([]);
      expect(lines.join('\n')).toContain(`tier-split-failed — 발사 0 · 카드 failed · ${reason}`);
      const card = readTaskAgentState<{ tasks: Record<string, TaskCard> }>(h.path).tasks;
      expect(Object.values(card).map((c) => [c.status, c.history.at(-1)?.event])).toEqual([['failed', 'tier-split-failed']]);
      expect(h.records).toMatchObject([{ cid: null, fromTier: '상', outcome: 'blocked', reason, slices: [], unavoidable: [],
        countScope: 'accepted-slices', totalSlices: 0, highSlices: 0, unavoidableCount: 0, unavoidableReasons: [] }]);
    } finally { h.off(); }
  }
});

test('TIER-SPLIT 디스패처 계약: 텍스트 출력 줄 머리 ta- = 카드 id 만 — 조각 발사는 첫 줄 ta-<조각 카드> · 막힘은 ta- 줄 0', async () => {
  // ta-dispatcher.sh 는 `tasks hand … --live 2>&1 | grep -E '^ta-' | head -1` 로 성패를 가른다.
  const split = tierSplitHarness(async () => ({ ok: true, redecomposed: 0, slices: [slice('a', '중'), slice('b', '하')] }));
  try {
    const { lines, code } = await cli(['task', 'hand', liveGoal('상 덩어리'), '--tier', '상', '--live'], split.deps);
    expect(code).toBe(0);
    const cards = Object.keys(readTaskAgentState<{ tasks: Record<string, TaskCard> }>(split.path).tasks);
    const taLines = lines.filter((l) => /^ta-/.test(l)).map((l) => l.split('\t')[0]);
    expect(lines[0]!.split('\t')[0]).toBe(taLines[0]);
    expect(taLines.sort()).toEqual(cards.sort());
    expect(taLines).toHaveLength(2);
  } finally { split.off(); }
  const blocked = tierSplitHarness(async () => ({ ok: false as const, reason: 'llm-timeout' }));
  try {
    const { lines, code } = await cli(['task', 'hand', liveGoal('상 덩어리'), '--tier', '상', '--live'], blocked.deps);
    expect(code).toBe(1);
    expect(lines.filter((l) => /^ta-/.test(l))).toEqual([]);
    expect(lines[0]).toMatch(/^tier-split-failed\tta-/);
  } finally { blocked.off(); }
});

test('TIER-SPLIT 분해 시간 상한: 매달린 분해기 → signal abort ⊕ 발사 0 · 막힘(decompose-timeout)', async () => {
  const h = tierSplitHarness();
  try {
    let aborted = false;
    const out = await handTaskWithTierSplit({ text: liveGoal('상 덩어리'), tier: '상', live: true, statePath: h.path, launcher: h.deps.taskLauncher!,
      decomposeTimeoutMs: 20,
      decompose: (_goal, opts) => new Promise(() => { opts?.signal?.addEventListener('abort', () => { aborted = true; }); }) });
    expect(out.kind).toBe('blocked');
    if (out.kind !== 'blocked') return;
    expect(out.reason).toBe('decompose-timeout: 20ms');
    expect(aborted).toBe(true);
    expect(h.calls).toEqual([]);
  } finally { h.off(); }
});

test('TIER-SPLIT 조각 카드는 호출자 id·pr·goalId 를 복제하지 않고 버린 것을 기록한다', async () => {
  const h = tierSplitHarness();
  try {
    const out = await handTaskWithTierSplit({ text: liveGoal('상 덩어리'), tier: '상', live: true, statePath: h.path, launcher: h.deps.taskLauncher!,
      id: 'ta-caller-chosen', cardFields: { pr: { number: 4242 }, goalId: 'goal-x' },
      decompose: async () => ({ ok: true, redecomposed: 0, slices: [slice('a', '중'), slice('b', '하')] }) });
    expect(out.kind).toBe('split');
    if (out.kind !== 'split') return;
    for (const piece of out.slices) {
      expect(piece.result?.card.id).not.toBe('ta-caller-chosen');
      expect(piece.result?.card.pr).toBeUndefined();
      expect(piece.result?.card.goalId).toBeUndefined();
    }
    expect(h.records[0]).toMatchObject({ outcome: 'split', dropped: { id: 'ta-caller-chosen', pr: { number: 4242 }, goalId: 'goal-x' } });
  } finally { h.off(); }
});

test('TIER-SPLIT 조각 문면은 부모 칸의 계약·완료 경계를 물려받아 운영 골 검사를 통과한다(10-21 DEVICE-FIRST-AUTHORING 발사 0 회귀)', async () => {
  const parent = '대상 경로: src/a.ts · src/b.ts · src/c.ts\n현재 계약: bun test src/a.test.ts → 0 fail.\n바꿀 것: 셋을 고친다.\n- 완료 경계 코드: 셋이 고쳐진다\n- 완료 경계 실물: fake 로 돌린 원문\n- 완료 경계 증거 명령: bun test src/a.test.ts\n경계: 셋만.';
  const bare = (name: string): SizedSlice => ({ goal: `대상 경로: src/${name}.ts · 동작: ${name} 고침`, files: 1, behaviours: 1, newFiles: 0, tier: '하' });
  const composed = composeSliceHandText(bare('a').goal, parent, { index: 1, total: 3, fromTier: '상', cid: 'CELL' });
  expect(composed.split('\n')[0]).toBe('대상 경로: src/a.ts · 동작: a 고침');
  expect(composed).toContain('조각 1/3 — 부모 CELL(상)');
  expect(composed).toContain('- 완료 경계 증거 명령: bun test src/a.test.ts');
  expect(composed).toContain('현재 계약: bun test src/a.test.ts → 0 fail.');
  expect(composed).not.toContain('대상 경로: src/a.ts · src/b.ts');
  const completeSlice = '대상 경로: src/ux-sim/device.ts · 동작: DEVICE-FIRST-STAGE\n완료 경계 코드: 장치 작성';
  expect(composeSliceHandText(completeSlice, '완료 경계 코드: 장치 작성',
    { index: 1, total: 2, fromTier: '상', cid: 'CELL' })).toContain('조각 1/2 — 부모 CELL(상)');
  expect(composeSliceHandText(bare('a').goal, '대상 경로: src/a.ts\n바꿀 것: 셋', { index: 1, total: 1, fromTier: '상', cid: null })).toBe(bare('a').goal);
  const h = tierSplitHarness();
  try {
    const out = await handTaskWithTierSplit({ text: parent, tier: '상', live: true, checklistId: 'CELL', checklistCell: () => undefined,
      preflightGoalDoneBoundary: true, statePath: h.path, launcher: h.deps.taskLauncher!,
      decompose: async () => ({ ok: true, redecomposed: 0, slices: [bare('a'), bare('b'), bare('c')] }) });
    expect(out.kind).toBe('split');
    if (out.kind !== 'split') return;
    expect(out.slices.map((s) => [s.error ?? null, s.result?.launched])).toEqual([[null, true], [null, true], [null, true]]);
    expect(h.calls).toHaveLength(3);
  } finally { h.off(); }
});

test('TIER-SPLIT 자식 골 본문은 부모의 TDD 검증 계획 다섯 줄과 관측된 무대 필드를 보존한다', async () => {
  const root = resolve(import.meta.dir, '../..');
  const ask = [
    '대상 경로: src/release-loop/resume.ts',
    '실패한 발행 런에서 `release resume --dry-run` 이 계획을 낸다.',
    '완료 경계 코드: child hand 본문에 TDD 계획이 있다',
    '완료 경계 실물: 격리 fake decomposition 으로 만든 child card',
    "완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts -t 'TIER-SPLIT 자식 골 본문은 부모의 TDD'",
  ].join('\n');
  const facts = { grounded: true, context: '', files: ['src/release-loop/resume.ts'], persistentEvidence: [], codeFacts: [],
    skillFacts: [], memoryFacts: [], documentFacts: [], documentMatches: [], searchTerms: ['resume'], genericSearchScope: false, refFacts: [], ptyFacts: [] };
  const deps: GoalAuthorDeps = { repositoryRoot: root, ground: async () => facts,
    enhance: async (original) => ({ original, checklist: ['실패 런에서 계획을 낸다.'], verbatimPreserved: true }),
    slugFn: async () => 'goal-tdd-plan-reaches-child' };
  const observed: Array<Record<string, unknown>> = [];
  const offEvents = debug.registerSink({ name: 'goal-tdd-child-plan', emit: (rec) => {
    if (rec.category === 'goal-author' && rec.event === 'verification-plan') observed.push(rec.data as Record<string, unknown>);
  } });
  const h = tierSplitHarness();
  try {
    const authored = await authorGoal(ask, deps);
    const parent = authored.document;
    expect(parent).toContain('### 검증 계획(TDD)');
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({ source: 'catalog', stageId: 'MS-02', menuPresent: true, catalogPresent: true });
    const child = '대상 경로: src/release-loop/resume.ts · 동작: 실패 런을 재개한다';
    const composed = composeSliceHandText(child, parent, { index: 1, total: 1, fromTier: '상', cid: 'GOAL-TDD-PLAN-REACHES-CHILD' });
    expect(composed).toContain('### 검증 계획(TDD)');

    const fencedAskOnly = `${child}\n\`\`\`text\n### 검증 계획(TDD)\n- ① 원문 안의 표제다\n\`\`\``;
    expect(composeSliceHandText(child, fencedAskOnly, { index: 1, total: 1, fromTier: '상', cid: 'CELL' })).toBe(child);

    const out = await handTaskWithTierSplit({ text: parent, tier: '상', live: true, checklistId: 'GOAL-TDD-PLAN-REACHES-CHILD',
      preflightGoalDoneBoundary: true, statePath: h.path, launcher: h.deps.taskLauncher!,
      decompose: async () => ({ ok: true, redecomposed: 0, slices: [{ goal: child, files: 1, behaviours: 1, newFiles: 0, tier: '하' }] }) });
    expect(out.kind).toBe('split');
    if (out.kind !== 'split') return;
    expect(out.slices).toHaveLength(1);
    expect(out.slices[0]?.error).toBeUndefined();
    const launchedText = out.slices[0]?.result?.card.text ?? '';
    expect(launchedText).toContain('### 검증 계획(TDD)');
    expect(launchedText.match(/^- [①②③④⑤]/gmu)).toHaveLength(5);
    expect(launchedText).toContain('완료 경계 코드: child hand 본문에 TDD 계획이 있다');
    expect(launchedText).toContain('완료 경계 실물: 격리 fake decomposition 으로 만든 child card');
    expect(launchedText).toContain("완료 경계 증거 명령: bun test src/task-agent/task-hand.test.ts -t 'TIER-SPLIT 자식 골 본문은 부모의 TDD'");
  } finally { h.off(); offEvents(); }
});

// 부모 칸에 상속할 경계 행이 «없는데도» 상속했다는 문구가 붙던 결함 — 경계 유무 두 사례를
// 직접 합성과 생산 경로(handTaskWithTierSplit → 카드 상태) 양쪽에서 잰다.
test('TIER-SPLIT 경계 없는 부모의 device-first 조각 문면 — 상속 문구 없음 · 경계 있는 부모는 그대로 상속', async () => {
  const deviceSlice = `대상 경로: src/ux-sim/device.ts · 동작: DEVICE-FIRST-STAGE\n완료 경계 코드: 장치 시험 1건이 먼저 빨개진다`;
  const featureSlice = '대상 경로: src/ux-sim/feature.ts · 기능: 표시 보정';
  const noBoundaryParent = '대상 경로: src/ux-sim/device.ts · src/ux-sim/feature.ts\n바꿀 것: 장치를 먼저 세우고 표시를 고친다.';

  // (경계 없음) 표지는 남고(리뷰 범위) 상속 주장은 빠진다.
  const deviceText = composeSliceHandText(deviceSlice, noBoundaryParent, { index: 1, total: 2, fromTier: '상', cid: 'CELL' });
  expect(deviceText).toContain('조각 1/2 — 부모 CELL(상)');
  expect(deviceText).toContain('완료 경계 코드: 장치 시험 1건이 먼저 빨개진다');
  expect(deviceText).not.toContain('물려받았다');
  expect(deviceText).not.toContain('아래 계약·완료 경계');
  // 기능 조각은 표지 자체가 붙지 않는다(경계 없음 + device-first 아님).
  expect(composeSliceHandText(featureSlice, noBoundaryParent, { index: 2, total: 2, fromTier: '상', cid: 'CELL' })).toBe(featureSlice);

  // (경계 있음) 상속 문구 ⊕ 부모 경계 행이 그대로 실린다.
  const boundaryParent = `${noBoundaryParent}\n- 완료 경계 증거 명령: bun test src/ux-sim/device.test.ts`;
  const inheritedText = composeSliceHandText(deviceSlice, boundaryParent, { index: 1, total: 2, fromTier: '상', cid: 'CELL' });
  expect(inheritedText).toContain('아래 계약·완료 경계는 부모 칸에서 물려받았다 — 이 조각 범위만 채운다.');
  expect(inheritedText).toContain('- 완료 경계 증거 명령: bun test src/ux-sim/device.test.ts');

  // 생산 경로 실물 — tasks hand 의 device-first 분해가 쓴 카드 문면을 상태에서 되읽는다.
  const h = tierSplitHarness();
  try {
    const out = await handTaskWithTierSplit({ text: noBoundaryParent, tier: '상', live: true, checklistId: 'CELL',
      statePath: h.path, launcher: h.deps.taskLauncher!,
      decompose: async () => ({ ok: true, redecomposed: 0, slices: [
        { goal: deviceSlice, files: 1, behaviours: 1, newFiles: 0, tier: '하', deviceFirst: 'device-test' },
        { goal: featureSlice, files: 1, behaviours: 1, newFiles: 0, tier: '중', deviceFirst: 'feature' },
      ] }) });
    expect(out.kind).toBe('split');
    if (out.kind !== 'split') return;
    expect(out.slices).toHaveLength(2);
    const cards = [readTaskCard(`${out.group}-1`, h.path)!, readTaskCard(`${out.group}-2`, h.path)!];
    expect(cards[0]!.text).toContain('조각 1/2 — 부모 CELL(상)');
    expect(cards[0]!.text).not.toContain('물려받았다');
    expect(cards[1]!.text).not.toContain('물려받았다');
    expect(h.records.at(-1)).toMatchObject({ cid: 'CELL', fromTier: '상', outcome: 'device-first-deferred' });
  } finally { h.off(); }
});

test('TIER-SPLIT (e) 중·하·tier 없음 hand 는 분해 호출 0 · 한 덩어리 발사 무변경', async () => {
  for (const tier of ['중', '하', undefined]) {
    const h = tierSplitHarness(async () => ({ ok: true, redecomposed: 0, slices: [slice('a', '하')] }));
    try {
      const text = liveGoal('작은 일');
      const { lines, code } = await cli(['task', 'hand', text, ...(tier ? ['--tier', tier] : []), '--live', '--json'], h.deps);
      expect(code).toBe(0);
      expect(h.decomposeCalls).toEqual([]);
      expect(h.calls.map((args) => args.at(-1))).toEqual([text]);
      expect((JSON.parse(lines[0]!) as { card: TaskCard }).card.tierSplit).toBeUndefined();
      expect(h.records).toEqual([]);
    } finally { h.off(); }
  }
});

test('TIER-SPLIT (f) 분해기 미배선(seam undefined 명시) = decomposer-unavailable → 실패와 구분: 한 덩어리 발사 ⊕ 기록', async () => {
  // 키 없음(기본 seam)은 이제 TC decomposeToTierSizedSlices = 실 LLM 이라 시험에서 부르지 않는다.
  {
    const h = tierSplitHarness(undefined);
    try {
      const text = liveGoal('상 덩어리');
      const { lines, code } = await cli(['task', 'hand', text, '--tier', '상', '--live', '--json'], h.deps);
      expect(code).toBe(0);
      expect(h.calls.map((args) => args.at(-1))).toEqual([text]);
      const card = readTaskCard((JSON.parse(lines[0]!) as { card: TaskCard }).card.id, h.path)!;
      expect([card.status, card.tier, card.tierSplit]).toEqual(['launched', '상', undefined]);
      expect(h.records).toMatchObject([{ cid: null, fromTier: '상', outcome: 'whole', reason: 'decomposer-unavailable', slices: [], unavoidable: [],
        countScope: 'accepted-slices', totalSlices: 0, highSlices: 0, unavoidableCount: 0, unavoidableReasons: [] }]);
    } finally { h.off(); }
  }
});

test('TIER-SPLIT 조각 카드는 부모 칸(checklistId)을 그대로 잇고 기록의 cid 가 그 칸이다', async () => {
  const h = tierSplitHarness();
  try {
    const out = await handTaskWithTierSplit({ text: liveGoal('상 덩어리'), tier: '상', live: true, checklistId: 'TIER-CELL', checklistCell: () => undefined,
      statePath: h.path, launcher: h.deps.taskLauncher!, decompose: async () => ({ ok: true, redecomposed: 0, slices: [slice('a', '중'), slice('b', '하')] }) });
    expect(out.kind).toBe('split');
    if (out.kind !== 'split') return;
    expect(out.slices.map((s) => [s.result?.card.checklistId, s.result?.card.tier, s.result?.launched])).toEqual([['TIER-CELL', '중', true], ['TIER-CELL', '하', true]]);
    expect(h.records[0]).toMatchObject({ cid: 'TIER-CELL', outcome: 'split' });
  } finally { h.off(); }
});

test('TA-PREFLIGHT ① launchArgs 는 정확 소스 pin 을 --source 로 싣는다', () => {
  const sha = 'a'.repeat(40);
  expect(launchArgs({ text: 'x', source: `commit:${sha}` })).toEqual(['harness', 'say', '--substrate', 'pod', '--merge-by-host', '--source', `commit:${sha}`, 'x']);
});

test('TA-PREFLIGHT ① handTask 는 commit:<40hex> 아닌 --source 를 거부한다', async () => {
  for (const bad of ['main', 'commit:abc', 'pr:12', `commit:${'A'.repeat(40)}`]) {
    await expect(handTask({ text: 'x', source: bad } as never)).rejects.toThrow(/--source/);
  }
});

test('tasks hand --mission 과 --source 를 같이 주면 거부 문구에 --source 가 보인다', async () => {
  const path = statePath();
  const r = await cli(['task', 'hand', '--mission', '- a\n- b', '--source', `commit:${'a'.repeat(40)}`], { taskStatePath: path });
  expect(r.code).toBe(1);
  expect(r.lines.join('\n')).toContain('--source');
  expect(r.lines.join('\n')).toContain('과제 한 줄에만 준다');
});

test('TA-PREFLIGHT ② launchArgs 는 이미지 digest pin 을 --image-digest 로 싣는다(source 와 함께)', () => {
  const dg = `sha256:${'a'.repeat(64)}`;
  const sha = 'b'.repeat(40);
  expect(launchArgs({ text: 'x', source: `commit:${sha}`, imageDigest: dg })).toEqual(['harness', 'say', '--substrate', 'pod', '--merge-by-host', '--source', `commit:${sha}`, '--image-digest', dg, 'x']);
  expect(launchArgs({ text: 'x' })).not.toContain('--image-digest');
});

test('TA-PREFLIGHT ② handTask 는 sha256:<64hex> 아닌 --image-digest 를 거부한다', async () => {
  for (const bad of ['latest', 'sha256:abc', `sha256:${'A'.repeat(64)}`, `docker://x@sha256:${'a'.repeat(64)}`, `sha256:${'a'.repeat(64)}\n`, `sha256:${'a'.repeat(64)}\r\n`, ` sha256:${'a'.repeat(64)}`, `sha256:${'a'.repeat(64)} `]) {
    await expect(handTask({ text: 'x', imageDigest: bad } as never)).rejects.toThrow(/--image-digest/);
  }
});

test('TA-PREFLIGHT ② tasks hand --mission 과 --image-digest 를 같이 주면 거부 문구에 --image-digest 가 보인다', async () => {
  const path = statePath();
  const r = await cli(['task', 'hand', '--mission', '- a\n- b', '--image-digest', `sha256:${'a'.repeat(64)}`], { taskStatePath: path });
  expect(r.code).toBe(1);
  expect(r.lines.join('\n')).toContain('--image-digest');
});

test('TA-LIVE hand --no-auto-merge: launchArgs 는 --no-auto-merge 를 싣고 --merge-by-host 를 싣지 않는다', () => {
  expect(launchArgs({ text: 'x', noAutoMerge: true })).toEqual(['harness', 'say', '--substrate', 'pod', '--no-auto-merge', 'x']);
  expect(launchArgs({ text: 'x' })).toEqual(['harness', 'say', '--substrate', 'pod', '--merge-by-host', 'x']);
  expect(launchArgs({ text: 'x', noAutoMerge: true })).not.toContain('--merge-by-host');
});

test('TA-LIVE hand --no-auto-merge 와 --ta-land 는 함께 못 준다(handTask 거부)', async () => {
  await expect(handTask({ text: 'x', noAutoMerge: true, taLand: true } as never)).rejects.toThrow(/--no-auto-merge 는 --ta-land 와 함께/);
});

test('실프로세스: tasks hand --no-auto-merge shadow 출력에 --no-auto-merge 가 있고 --merge-by-host 는 없다', async () => {
  const r = await simCli(['tasks', 'hand', 'ship it', '--no-auto-merge'], { mode: 'spawn', allowPaths: [['tasks', 'hand']], timeoutMs: 120_000 });
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('harness say --substrate pod --no-auto-merge');
  expect(r.stdout).not.toContain('--merge-by-host');
}, 150_000);

test('실프로세스: tasks hand (옵션 없음) 은 종전대로 --merge-by-host — 회귀 없음', async () => {
  const r = await simCli(['tasks', 'hand', 'ship it'], { mode: 'spawn', allowPaths: [['tasks', 'hand']], timeoutMs: 120_000 });
  expect(r.exitCode).toBe(0);
  expect(r.stdout).toContain('harness say --substrate pod --merge-by-host');
  expect(r.stdout).not.toContain('--no-auto-merge');
}, 150_000);


test('TA-BUDGET-WALL ③: taBudgetWallRefusal — 실값 예산 파싱 실패만 거부 사유, 빈 값·«모름»은 통과', () => {
  const parsed = parseWorkOrder(JSON.stringify(fullWorkOrder));
  if (!parsed.ok) throw new Error(parsed.reason);
  expect(taBudgetWallRefusal({ ...parsed.order, budget: 'time=1800s usd=1' })).toBe(undefined);
  expect(taBudgetWallRefusal({ ...parsed.order, budget: '모름' })).toBe(undefined);
  expect(taBudgetWallRefusal(undefined)).toBe(undefined);
  const refusal = taBudgetWallRefusal({ ...parsed.order, budget: 'time=7200s usd=1' });
  expect(typeof refusal).toBe('string');
  expect(refusal!.length).toBeGreaterThan(0);
});

test('TA-BUDGET-WALL ③④: 실값 예산 파싱 실패면 발사를 거부한다(fail-closed · launch-refused-budget)', async () => {
  const parsed = parseWorkOrder(JSON.stringify(fullWorkOrder));
  if (!parsed.ok) throw new Error(parsed.reason);
  const root = mkdtempSync(join(tmpdir(), 'ta-budget-wall-'));
  const statePath = join(root, 'tasks.json');
  const launcher = () => { throw new Error('TA-BUDGET-WALL: 발사가 허용되어선 안 된다'); };
  const r = await handTask({
    id: 'ta-budget-wall', text: '예산 벽 결함 수리', seat: 'TC', checklistId: 'CL-1', checklistVersion: '1', noAutoMerge: true,
    workOrder: { ...parsed.order, budget: 'time=7200s usd=1' },
    statePath, prelaunchInspector: () => ({ reason: 'test' }), launcher,
  });
  expect(r.launched).toBe(false);
  expect(r.reason ?? '').toContain('launch-refused-budget');
  expect(r.card.history.some((h) => h.event === LAUNCH_REFUSED_BUDGET_EVENT)).toBe(true);
  // writeCard는 statePath 문서의 tasks 맵에 병합 영속한다(writeTaskCards: {...disk, tasks}) — cards 키가 아니라 tasks 에서 읽는다.
  expect((JSON.parse(readFileSync(statePath, 'utf8')).tasks['ta-budget-wall'].history as Array<{ event: string }>).some((h) => h.event === LAUNCH_REFUSED_BUDGET_EVENT)).toBe(true);
  rmSync(root, { recursive: true, force: true });
});

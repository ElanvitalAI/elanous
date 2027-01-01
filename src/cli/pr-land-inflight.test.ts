import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { resetEffectiveInstanceRoot } from '../instance/resolve.js';
import { INFLIGHT_REGISTRY_FILE, listInflight, registerInflight } from '../pr-tool/inflight-registry.js';
import { registerPrCommands, runPrLand, type PrLandDeps } from './pr-cli.js';

// INFLIGHT-REGISTRY: pr land 가 병합에 성공하면 그 PR 을 연 카드의 비행 중 줄을 지운다.
let freezeRoot = '';
let stateDir = '';
let savedStateDir: string | undefined;
let savedTrack: string | undefined;
let savedTrainRunner: string | undefined;
beforeEach(() => {
  freezeRoot = mkdtempSync(join(tmpdir(), 'pr-land-inflight-freeze-'));
  stateDir = mkdtempSync(join(tmpdir(), 'pr-land-inflight-state-'));
  savedStateDir = process.env.ELANOUS_STATE_DIR;
  savedTrack = process.env.ELANOUS_TRACK;
  savedTrainRunner = process.env.ELANOUS_TRAIN_RUNNER;
  process.env.ELANOUS_STATE_DIR = stateDir;
  process.env.ELANOUS_TRACK = 'inflight-test';
  process.env.ELANOUS_TRAIN_RUNNER = '1';
  resetEffectiveInstanceRoot();
});
afterEach(() => {
  if (savedStateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedStateDir;
  if (savedTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = savedTrack;
  if (savedTrainRunner === undefined) delete process.env.ELANOUS_TRAIN_RUNNER; else process.env.ELANOUS_TRAIN_RUNNER = savedTrainRunner;
  resetEffectiveInstanceRoot();
  rmSync(freezeRoot, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

function land(taskStatePath: string, merged: boolean, onMergedSupersede?: PrLandDeps['onMergedSupersede'], changedFiles = ['src/cli/x.ts'], onMergedConductorCellFragments?: PrLandDeps['onMergedConductorCellFragments'], onMergeAttempt?: () => void) {
  const deps: PrLandDeps = {
    prodFreezeRoot: freezeRoot,
    taskStatePath,
    ...(onMergedSupersede ? { onMergedSupersede } : {}),
    ...(onMergedConductorCellFragments ? { onMergedConductorCellFragments } : {}),
    currentBranch: () => 'feat/inflight',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git' && args[0] === 'remote') return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
      if (command === 'git' && args[0] === 'rev-parse') return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : '/tmp/inflight-test' };
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') return { ok: true, out: `${changedFiles.join('\n')}\n` };
      if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
      return { ok: true, out: '' };
    },
    listUnfinishedRuns: () => [],
    queryRunningRuns: () => { throw new Error('observation unavailable'); },
    runTypecheckGate: () => true,
    runIsolationGate: () => true,
    runMockModuleRestoreGate: () => true,
    runModelHardcodeGate: () => true,
    runDaemonPortGate: () => true,
    runPublicLeakGate: () => 0,
    runExportLeakCheck: () => ({ measured: true, hits: [] }),
    runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
    runTestInterferenceGate: async () => 0,
    runLandGlobalChecks: () => true,
    runAndroidGate: () => true,
    runPwaGate: () => true,
    runIosGate: () => true,
    listOpenPrs: () => [],
    out: { log: () => {}, error: () => {} },
    manager: {
      findPrForBranchOutcome: () => ({ status: 'NOT_FOUND' }),
      upsertPr: () => ({ ok: true, url: 'https://github.com/example/repo/pull/27777', reused: true }),
      mergePrOutcome: () => {
        onMergeAttempt?.();
        return merged ? { ok: true, kind: 'merged' } : { ok: false, kind: 'not-merged', state: 'CLOSED' };
      },
    } as unknown as PrLandDeps['manager'],
  };
  return runPrLand({ body: 'inflight landing test.' }, deps);
}

function fixture(): { taskStatePath: string; registry: string } {
  const dir = mkdtempSync(join(tmpdir(), 'pr-land-inflight-cards-'));
  const taskStatePath = join(dir, 'task-agent-actions.json');
  writeFileSync(taskStatePath, JSON.stringify({ tasks: {
    'ta-landed': { id: 'ta-landed', text: 't', createdAt: '2026-10-17T00:00:00Z', status: 'launched', history: [], runId: 'run-landed', pr: { number: 27777 } },
    'ta-other': { id: 'ta-other', text: 't', createdAt: '2026-10-17T00:00:00Z', status: 'launched', history: [], runId: 'run-other' },
  } }));
  const registry = join(dir, INFLIGHT_REGISTRY_FILE);
  registerInflight({ runId: 'run-landed', cell: 'CELL-L', intent: 'landed', files: ['src/cli/x.ts'], cardId: 'ta-landed' }, { path: registry });
  registerInflight({ runId: 'run-other', cell: 'CELL-O', intent: 'other', files: ['src/cli/x.ts'], cardId: 'ta-other' }, { path: registry });
  return { taskStatePath, registry };
}

test('병합 성공 뒤 그 PR 카드의 줄만 지운다', async () => {
  const { taskStatePath, registry } = fixture();
  expect(await land(taskStatePath, true)).toBe(0);
  expect(listInflight({}, { path: registry }).map((entry) => entry.runId)).toEqual(['run-other']);
});

test('병합 실패면 줄을 남긴다', async () => {
  const { taskStatePath, registry } = fixture();
  let attempted = false;
  expect(await land(taskStatePath, false, undefined, undefined, undefined, () => { attempted = true; })).toBe(1);
  expect(attempted).toBe(true);
  expect(listInflight({}, { path: registry }).map((entry) => entry.runId)).toEqual(['run-landed', 'run-other']);
});

test('병합 확인 뒤 같은 칸 정리 훅을 호출하고, 정리 오류가 착지 결과를 되돌리지 않는다', async () => {
  const { taskStatePath } = fixture();
  const called: Array<{ number: number; cwd: string }> = [];
  expect(await land(taskStatePath, true, async (number, cwd) => {
    called.push({ number, cwd });
    throw new Error('GitHub comment unavailable');
  })).toBe(0);
  expect(called).toEqual([{ number: 27777, cwd: process.cwd() }]);
  called.length = 0;
  expect(await land(taskStatePath, false, async (number, cwd) => { called.push({ number, cwd }); })).toBe(1);
  expect(called).toEqual([]);
});

test('fragment-only 착지 뒤 생성 전용 지도 PR을 열고, 초기 마이그레이션은 건너뛴다', async () => {
  const { taskStatePath } = fixture();
  const called: number[] = [];
  expect(await land(taskStatePath, true, undefined, ['docs/conductor/cells/release-loop.md'], async (number) => {
    called.push(number);
    return 'https://github.com/example/repo/pull/99';
  })).toBe(0);
  expect(called).toEqual([27777]);
  called.length = 0;
  expect(await land(taskStatePath, true, undefined, ['docs/conductor/cells/conductor.md', 'docs/conductor/CONDUCTOR.md'], async (number) => {
    called.push(number);
    return undefined;
  })).toBe(0);
  expect(called).toEqual([]);
});

test('pr supersede-drafts --pr dispatches the pinned merged PR to the cleanup hook', async () => {
  const calls: Array<{ number: number; cwd: string }> = [];
  const cli = new Command();
  registerPrCommands(cli, { onMergedSupersede: async (number, cwd) => { calls.push({ number, cwd }); } });
  await cli.parseAsync(['node', 'test', 'pr', 'supersede-drafts', '--pr', '90']);
  expect(calls).toEqual([{ number: 90, cwd: process.cwd() }]);
});

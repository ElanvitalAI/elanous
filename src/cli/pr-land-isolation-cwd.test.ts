// 🩸 2026-09-25 — `pr land` 의 격리 게이트가 «착지하는 트리»가 아니라 bin 이 있는 트리(pilot)를 검사했다.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  exportImportBlock,
  prLandIsolationGateFailureMessage,
  runPrLand,
  runPrLandExportImportCheck,
  runPrLandIsolationGate,
  type PrLandDeps,
} from './pr-cli.js';

function repo(withHardcode: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'iso-gate-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  writeFileSync(join(dir, 'scripts', 'isolation-hardcode-baseline.txt'), '');
  writeFileSync(join(dir, 'src', 'a.ts'), withHardcode
    ? "import { homedir } from 'node:os';\nimport { join } from 'node:path';\nexport const p = join(homedir(), '.elanous', 'auth.json');\n"
    : "export const p = 1;\n");
  spawnSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

const quiet = { log: () => {}, error: () => {} };

test('the gate judges the tree being landed (cwd), not the tree the CLI binary lives in', () => {
  expect(runPrLandIsolationGate(quiet, repo(true))).toBe(false);
  expect(runPrLandIsolationGate(quiet, repo(false))).toBe(true);
});

test('PR-LAND-ISOLATION-GATE-WHOLE-TREE: a drift in a file this landing does not touch does not block it', () => {
  const dir = repo(true);
  writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 1;\n');
  expect(runPrLandIsolationGate(quiet, dir, undefined, ['src/b.ts'])).toBe(true);
  expect(runPrLandIsolationGate(quiet, dir, undefined, ['src/a.ts'])).toBe(false);
  expect(runPrLandIsolationGate(quiet, dir, undefined, ['src/b.ts', 'src/a.ts'])).toBe(false);
});

test('unknown or empty changed files = the whole tree (never a silent skip)', () => {
  const dir = repo(true);
  expect(runPrLandIsolationGate(quiet, dir, undefined, [])).toBe(false);
  expect(runPrLandIsolationGate(quiet, dir, undefined, undefined)).toBe(false);
});

test('a subdirectory resolves to the repository top level', () => {
  const dir = repo(true);
  expect(runPrLandIsolationGate(quiet, join(dir, 'src'))).toBe(false);
});

test('the export-import gate judges the tree being landed (cwd), not the tree the CLI binary lives in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'import-gate-cwd-'));
  mkdirSync(join(dir, 'node_modules/typescript'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/typescript/package.json'), '{"name":"typescript","version":"0.0.0","main":"index.js"}\n');
  writeFileSync(join(dir, 'node_modules/typescript/index.js'), 'module.exports = {};\n');
  mkdirSync(join(dir, 'src/decisions'), { recursive: true });
  mkdirSync(join(dir, 'src/directives'), { recursive: true });
  mkdirSync(join(dir, 'release'), { recursive: true });
  writeFileSync(join(dir, 'release/public-export.yaml'), 'include: ["src/**"]\nexclude: ["src/directives/directive-index*"]\n');
  writeFileSync(join(dir, 'src/directives/directive-index.ts'), 'export const index = 1;\n');
  writeFileSync(join(dir, 'src/decisions/proact-meter.ts'), "import { index } from '../directives/directive-index.js';\nexport const meter = index;\n");
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['add', '-A'], { cwd: dir });
  const errors: string[] = [];
  const out = { log: () => {}, error: (line: string) => errors.push(line) };
  expect(await exportImportBlock(
    ['src/decisions/proact-meter.ts'],
    () => runPrLandExportImportCheck(['src/decisions/proact-meter.ts'], join(dir, 'src')),
    out,
  )).toBe(false);
  expect(errors.join('\n')).toContain('src/decisions/proact-meter.ts:1 → src/directives/directive-index.ts');
});

function makePrLandFixture(cwd: string, changedFiles: readonly string[] | null) {
  const freezeRoot = mkdtempSync(join(tmpdir(), 'iso-gate-freeze-'));
  const logs: string[] = [];
  const errors: string[] = [];
  const deps: PrLandDeps = {
    prodFreezeRoot: freezeRoot,
    taskStatePath: join(freezeRoot, 'task-agent-actions.json'),
    currentBranch: () => 'feat/isolation-scope-test',
    resolveBase: (_run, _cwd, explicit) => explicit ?? 'origin/main',
    run: (command, args) => {
      if (command === 'git' && args[0] === 'remote') {
        return { ok: true, out: args[1] === 'get-url' ? 'https://github.com/example/repo.git' : 'origin' };
      }
      if (command === 'git' && args[0] === 'rev-parse') {
        if (args[1] === '--verify') return { ok: true, out: 'b'.repeat(40) };
        return { ok: true, out: args[1] === 'HEAD' ? 'a'.repeat(40) : cwd };
      }
      if (command === 'git' && args[0] === 'rev-list') return { ok: true, out: '0\t0\n' };
      if (command === 'git' && args[0] === 'diff' && args[1] === '--name-only') {
        if (changedFiles === null) return { ok: false, out: '' };
        return { ok: true, out: changedFiles.length > 0 ? `${changedFiles.join('\n')}\n` : '' };
      }
      if (command === 'gh' && args.includes('baseRefName')) return { ok: true, out: 'main\n' };
      return { ok: true, out: '' };
    },
    listUnfinishedRuns: () => [],
    queryRunningRuns: () => { throw new Error('observation unavailable'); },
    runTypecheckGate: () => true,
    runMockModuleRestoreGate: () => true,
    runModelHardcodeGate: () => true,
    runDaemonPortGate: () => true,
    runPublicLeakGate: () => 0,
    runExportLeakCheck: () => ({ measured: true, hits: [] }),
    runExportImportCheck: () => ({ measured: true, hits: [], unseen: 0 }),
    hostName: () => 'test-node',
    runTestInterferenceGate: async () => 0,
    runLandGlobalChecks: () => true,
    runAndroidGate: () => true,
    runPwaGate: () => true,
    runIosGate: () => true,
    listOpenPrs: () => [],
    out: { log: (m) => logs.push(m), error: (m) => errors.push(m) },
    manager: {
      findPrForBranchOutcome: () => ({ status: 'NOT_FOUND' }),
      upsertPr: () => ({ ok: true, url: 'https://github.com/example/repo/pull/38665', reused: true }),
      mergePrOutcome: () => ({ ok: true, kind: 'merged' }),
    } as unknown as PrLandDeps['manager'],
  };
  return { deps, logs, errors, cleanup: () => rmSync(freezeRoot, { recursive: true, force: true }) };
}

test('PR-LAND-ISOLATION-GATE-WHOLE-TREE: prLand passes clean changed files on a red tree and splits changed-files vs whole-tree refusal messages', async () => {
  const dir = repo(true);
  writeFileSync(join(dir, 'src', 'b.ts'), 'export const b = 1;\n');

  const cleanPass = makePrLandFixture(dir, ['src/b.ts']);
  const dirtyChanged = makePrLandFixture(dir, ['src/a.ts']);
  const wholeTreeDebt = makePrLandFixture(dir, []);

  try {
    // 1) Clean changed files on a red tree: pr land passes isolation-gate
    expect(await runPrLand({ cwd: dir, body: 'clean change on red tree.' }, cleanPass.deps)).toBe(0);
    expect(cleanPass.errors.filter((line) => line.includes('isolation-gate'))).toEqual([]);

    // 2) Dirty changed files: pr land blocks with changed-files refusal message
    expect(await runPrLand({ cwd: dir, body: 'dirty changed file.' }, dirtyChanged.deps)).toBe(1);
    const dirtySummary = dirtyChanged.errors.find((line) => line.startsWith('✗ isolation-gate:'));
    const dirtyGateLine = dirtyChanged.errors.find((line) => line.startsWith('[isolation-gate] FAIL'));
    expect(dirtySummary).toBe(prLandIsolationGateFailureMessage(['src/a.ts']));
    expect(dirtySummary).toContain('changed files introduce new homedir+.elanous hardcoding');
    expect(dirtyGateLine).toContain('(changed-files)');

    // 3) Empty/unavailable changed files (whole-tree fallback): pr land blocks with whole-tree baseline-debt message
    expect(await runPrLand({ cwd: dir, body: 'unknown changed files.' }, wholeTreeDebt.deps)).toBe(1);
    const wholeTreeSummary = wholeTreeDebt.errors.find((line) => line.startsWith('✗ isolation-gate:'));
    const wholeTreeGateLine = wholeTreeDebt.errors.find((line) => line.startsWith('[isolation-gate] FAIL'));
    expect(wholeTreeSummary).toBe(prLandIsolationGateFailureMessage([]));
    expect(wholeTreeSummary).toContain('whole-tree scan found baseline debt');
    expect(wholeTreeSummary).not.toContain('changed files introduce');
    expect(wholeTreeGateLine).toContain('(whole-tree)');

    // 4) Both refusal surfaces strictly distinguish changed-files vs whole-tree failures
    expect(dirtySummary).not.toBe(wholeTreeSummary);
    expect(dirtyGateLine).not.toBe(wholeTreeGateLine);
  } finally {
    cleanPass.cleanup();
    dirtyChanged.cleanup();
    wholeTreeDebt.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
});

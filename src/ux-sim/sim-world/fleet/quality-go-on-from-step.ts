// QUALITY-GO-ON-FROM-STEP — A check that lost its server goes on from the first unfinished step
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function git(cwd: string, args: readonly string[]): string {
  const r = spawnSync('git', [...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function writeRepoFile(repo: string, rel: string, content: string): void {
  const full = join(repo, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function recoveryScene(refusal: boolean): SimWorldScenario {
  return {
    id: refusal ? 'QUALITY-GO-ON-AFTER-SLOT-REFUSAL' : 'QUALITY-GO-ON-FROM-STEP',
    title: 'A check that lost its server goes on from the first unfinished step',
    async run(ctx) {
      const root = ctx.universeRoot;
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat');
      const repo = join(root, 'repo');
      const runsLog = join(root, 'runs.log');
      mkdirSync(repo, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      mkdirSync(seatState, { recursive: true });

      git(repo, ['init', '-q']);
      git(repo, ['config', 'user.email', 'sim@elanous.test']);
      git(repo, ['config', 'user.name', 'Sim']);
      writeRepoFile(repo, 'README.md', 'init\n');
      writeRepoFile(repo, 'scripts/ci-typecheck-changed.ts', [
        "import { appendFileSync, existsSync, readFileSync } from 'node:fs';",
        "const log = process.env.SIM_RUNS_LOG!;",
        "appendFileSync(log, 'changed-tsc\\n');",
        "const modeFile = process.env.SIM_TSC_MODE_FILE!;",
        "if (existsSync(modeFile) && readFileSync(modeFile, 'utf8').trim() === 'refuse') { console.error('TSC_SLOT refused host=spot-1 reason=no-free-slot'); process.exit(1); }",
        "if (existsSync(modeFile) && readFileSync(modeFile, 'utf8').trim() === 'kill') {",
        "  console.error('[tsc-gate] ⛔ 실행 판정 실패 — tsc 실행 실패 (signal=SIGKILL)');",
        "  process.exit(137);",
        "}",
        "process.exit(0);",
      ].join('\n'));
      writeRepoFile(repo, 'scripts/ci-public-export-import-gate.ts', [
        "import { appendFileSync } from 'node:fs';",
        "// --new-since",
        "appendFileSync(process.env.SIM_RUNS_LOG!, 'public-imports\\n');",
        "process.exit(0);",
      ].join('\n'));
      git(repo, ['add', '.']);
      git(repo, ['commit', '-q', '-m', 'main init']);
      const mainSha1 = git(repo, ['rev-parse', 'HEAD']);
      git(repo, ['update-ref', 'refs/remotes/origin/main', mainSha1]);

      writeRepoFile(repo, 'src/app.ts', 'export const ok = 1;\n');
      writeRepoFile(repo, 'src/app.test.ts', [
        "import { expect, test } from 'bun:test';",
        "import { appendFileSync } from 'node:fs';",
        "test('app ok', () => {",
        "  appendFileSync(process.env.SIM_RUNS_LOG!, 'focused\\n');",
        "  expect(1).toBe(1);",
        "});",
      ].join('\n'));
      git(repo, ['add', '.']);
      git(repo, ['commit', '-q', '-m', 'pr change']);
      const head = git(repo, ['rev-parse', 'HEAD']);

      const tscModeFile = join(root, 'tsc-mode.txt');
      const runScriptOnServer = (host: string, script: string) => {
        const work = join(root, `work-${host}-${Date.now()}`);
        git(root, ['clone', '-q', repo, work]);
        git(work, ['update-ref', 'refs/remotes/origin/main', git(repo, ['rev-parse', 'refs/remotes/origin/main'])]);
        git(work, ['checkout', '-q', '--detach', head]);
        const r = spawnSync('bun', ['-e', script], {
          cwd: work,
          encoding: 'utf8',
          env: { ...process.env, SIM_RUNS_LOG: runsLog, SIM_TSC_MODE_FILE: tscModeFile },
        });
        return { kind: 'done' as const, rc: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ms: 100 };
      };

      const store = liveDeskStore(stateRoot);
      const kinds = loadJobKinds();
      const job: Job = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '9001', head } }, 1_700_000_000_000).job;

      // 1. Server spot-1 finishes diff-check and focused, then dies during changed-tsc.
      writeFileSync(tscModeFile, refusal ? 'refuse' : 'kill', 'utf8');
      const attempt1 = runPregateLightJob({ ...job, host: 'spot-1', attempt: 1 }, {
        stateRoot,
        seatState,
        timeoutMs: 60_000,
        ratchet: null,
        ensureCommit: () => ({ ok: true }),
        runRemote: (_h, script) => runScriptOnServer('spot-1', script),
      });
      const runsAfter1 = existsSync(runsLog) ? readFileSync(runsLog, 'utf8').trim().split('\n') : [];

      // 2. Server spot-2 takes over: reuses diff-check and focused, resumes from changed-tsc.
      writeFileSync(tscModeFile, 'pass', 'utf8');
      const attempt2 = runPregateLightJob({ ...job, host: 'spot-2', attempt: 2 }, {
        stateRoot,
        seatState,
        timeoutMs: 60_000,
        ratchet: null,
        ensureCommit: () => ({ ok: true }),
        runRemote: (_h, script) => runScriptOnServer('spot-2', script),
      });
      const runsAfter2 = existsSync(runsLog) ? readFileSync(runsLog, 'utf8').trim().split('\n') : [];

      // 3. Advance origin/main (changed input for focused, changed-tsc, public-imports) and run on spot-3.
      git(repo, ['checkout', '-q', mainSha1]);
      writeRepoFile(repo, 'docs/note.md', 'main moved\n');
      git(repo, ['add', 'docs/note.md']);
      git(repo, ['commit', '-q', '-m', 'main advance']);
      const mainSha2 = git(repo, ['rev-parse', 'HEAD']);
      git(repo, ['update-ref', 'refs/remotes/origin/main', mainSha2]);

      const attempt3 = runPregateLightJob({ ...job, host: 'spot-3', attempt: 3 }, {
        stateRoot,
        seatState,
        timeoutMs: 60_000,
        ratchet: null,
        ensureCommit: () => ({ ok: true }),
        runRemote: (_h, script) => runScriptOnServer('spot-3', script),
      });
      const runsAfter3 = existsSync(runsLog) ? readFileSync(runsLog, 'utf8').trim().split('\n') : [];

      ctx.recorder.event('quality-go-on-from-step', {
        attempt1Failed: 'failed' in attempt1 ? attempt1.failed : false,
        attempt2Rc: 'rc' in attempt2 ? attempt2.rc : null,
        attempt3Rc: 'rc' in attempt3 ? attempt3.rc : null,
        runsAfter1,
        runsAfter2,
        runsAfter3,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: runsAfter3.length, costUsd: 0, timeMs: 300 });

      const c1Ok = 'failed' in attempt1 && attempt1.failed === true
        && 'rc' in attempt2 && attempt2.rc === 0
        && JSON.stringify(runsAfter1) === JSON.stringify(['focused', 'changed-tsc', 'public-imports'])
        && JSON.stringify(runsAfter2) === JSON.stringify(['focused', 'changed-tsc', 'public-imports', 'changed-tsc']);

      const c2AndE1Ok = 'rc' in attempt3 && attempt3.rc === 0
        && JSON.stringify(runsAfter3) === JSON.stringify(['focused', 'changed-tsc', 'public-imports', 'changed-tsc', 'focused', 'changed-tsc', 'public-imports']);

      if (!c1Ok) {
        return simWorldFailure(
          'C1: expected attempt2 to resume from changed-tsc without rerunning focused',
          `attempt1=${JSON.stringify(attempt1)} attempt2=${JSON.stringify(attempt2)} runsAfter1=${JSON.stringify(runsAfter1)} runsAfter2=${JSON.stringify(runsAfter2)}`,
        );
      }
      if (!c2AndE1Ok) {
        return simWorldFailure(
          'C2/E1: expected changed origin/main input to rerun focused, changed-tsc, public-imports',
          `attempt3=${JSON.stringify(attempt3)} runsAfter3=${JSON.stringify(runsAfter3)}`,
        );
      }
      return { ok: true };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [recoveryScene(false), recoveryScene(true)];

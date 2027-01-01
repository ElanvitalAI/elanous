// QUALITY-GO-ON-FROM-STEP — A check that lost its server goes on from the first unfinished step
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dispatchOnce, fileDeskStore, interruptAttempt, parseJobKinds, submit, type Job } from '../../../kit/gate-desk/index.js';
import { interruptSpotJobs, liveDeskStore, loadJobKinds, runPregateLightJob, settlePullPregateJob } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, makePullReceiptUpload } from '../../../kit/gate-desk/pull.js';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  recoveryScene(false),
  recoveryScene(true),
  {
    id: 'QUALITY-GO-ON-FROM-STEP-PARTIAL-RECEIPT',
    title: 'Partial: interrupted attempts preserve only their own receipts',
    async run(ctx) {
      const kinds = parseJobKinds(readFileSync(new URL('../../../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
      const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => 1000);
      const deps = {
        nowMs: 1000, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: () => 42,
        room: (lane: string) => lane === 'pregate' ? [{ host: 'spot1', free: 2 }] : [], registryHosts: () => new Set(['spot1']),
      };
      const run = (pr: string, receiptAttempt: number) => {
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr, head: 'a'.repeat(40) } }, 0).job;
        dispatchOnce(store, kinds, deps);
        const running = store.read(job.key)!;
        const dir = join(store.root, 'receipts', job.key);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ key: job.key, kind: 'pregate-light', attempt: receiptAttempt, params: { pr, head: 'a'.repeat(40) }, steps: [{ name: 'focused', exit: 0 }] }));
        interruptAttempt(store, running, deps);
        const partial = JSON.parse(readFileSync(join(dir, '1.partial.json'), 'utf8')) as { receiptPath?: string };
        return { queued: store.read(job.key), copied: existsSync(join(dir, 'interrupted-1.json')), partial };
      };
      const current = run('101', 1);
      const stale = run('102', 2);
      // A complete result uploaded before the host disappears must not be thrown away by the spot watcher.
      const stateRoot = join(ctx.universeRoot, 'hq'), seatState = join(ctx.universeRoot, 'seat');
      const liveStore = liveDeskStore(stateRoot);
      const head = 'b'.repeat(40), id = 'c'.repeat(32), host = 'spot2';
      const live = submit(liveStore, loadJobKinds(), { kind: 'pregate-light', by: 'SIM', params: { pr: '103', head } }, 0).job;
      liveStore.write({ ...live, status: 'running', host, remoteRun: { id, transport: 'pull', delta: null } });
      const stdout = '__GATE_DESK_PREGATE_BEGIN__\n' + JSON.stringify({ head, grade: 'L2', focused: ['src/a.test.ts'], steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }], failure: null }) + '\n__GATE_DESK_PREGATE_END__\n';
      const upload = makePullReceiptUpload({ id, jobKey: live.key, attempt: 1, host, head }, { rc: 0, ms: 20, stdout, stderr: '\n__GATE_REMOTE_RC=0\n' });
      const accepted = acceptPullReceipt(stateRoot, upload);
      interruptSpotJobs(stateRoot, host, 1000);
      const retained = liveStore.read(live.key);
      const runner = { local: () => ({ rc: 0, stdout: '', stderr: '' }), ssh: () => { throw new Error('lost host'); } };
      const settled = settlePullPregateJob(stateRoot, live.key, 1, { pregateBoundary: { seatState, runner, pull: true } });
      const checks = {
        current: current.queued?.status === 'queued' && current.queued.attempt === 2 && current.copied,
        stale: stale.queued?.status === 'queued' && stale.queued.attempt === 2 && !stale.copied && !stale.partial.receiptPath,
        completed: accepted.ok && retained?.status === 'running' && retained.attempt === 1 && settled?.status === 'done' && settled.result?.rc === 0,
      };
      ctx.recorder.event('partial-interruption-evidence', { checks });
      const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
      return failed.length ? simWorldFailure('interruption evidence checks failed: ' + failed.join(', ') + ' ' + JSON.stringify({ accepted, retained, settled })) : { ok: true };
    },
  },
];

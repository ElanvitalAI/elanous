import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { interruptAttempt, submit, type Job } from './index.js';
import {
  buildPregateLightScript,
  liveDeskStore,
  loadJobKinds,
  loadPregateStepCheckpoints,
  parseStepCheckpointsFromStdout,
  runJobOnce,
  runPregateLightJob,
  savePregateStepCheckpoints,
  type PregateStepCheckpoint,
} from './live.js';
import { stepCheckpointPath, STEP_CHECKPOINT_PREFIX } from './pregate-step-checkpoints.js';
import { pollRemote, type RemoteHandle } from './detached.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/quality-go-on-from-step.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: readonly string[]): string {
  const r = spawnSync('git', [...args], { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function put(repo: string, rel: string, content: string): void {
  const full = join(repo, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function makeFixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), 'pregate-recovery-'));
  temps.push(root);
  const stateRoot = join(root, 'state');
  const seatState = join(root, 'seat');
  const repo = join(root, 'repo');
  const runsLog = join(root, 'runs.log');
  const tscModeFile = join(root, 'tsc-mode.txt');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(seatState, { recursive: true });
  mkdirSync(repo, { recursive: true });

  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'test@elanous.test']);
  git(repo, ['config', 'user.name', 'Test']);
  put(repo, 'README.md', 'init\n');
  put(repo, 'scripts/ci-typecheck-changed.ts', [
    "import { appendFileSync, existsSync, readFileSync } from 'node:fs';",
    "appendFileSync(process.env.REC_RUNS_LOG!, 'changed-tsc\\n');",
    "const modeFile = process.env.REC_TSC_MODE!;",
    "if (existsSync(modeFile) && readFileSync(modeFile, 'utf8').trim() === 'refuse') { console.error('TSC_SLOT refused host=spot-1 reason=no-free-slot'); process.exit(1); }",
    "if (existsSync(modeFile) && readFileSync(modeFile, 'utf8').trim() === 'kill') {",
    "  console.error('[tsc-gate] ⛔ 실행 판정 실패 — tsc 실행 실패 (signal=SIGKILL)');",
    "  process.exit(137);",
    "}",
    "process.exit(0);",
  ].join('\n'));
  put(repo, 'scripts/ci-public-export-import-gate.ts', [
    "import { appendFileSync } from 'node:fs';",
    "// --new-since",
    "appendFileSync(process.env.REC_RUNS_LOG!, 'public-imports\\n');",
    "process.exit(0);",
  ].join('\n'));
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'main init']);
  const mainSha1 = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['update-ref', 'refs/remotes/origin/main', mainSha1]);

  put(repo, 'src/mod.ts', 'export const x = 1;\n');
  put(repo, 'src/mod.test.ts', [
    "import { expect, test } from 'bun:test';",
    "import { appendFileSync } from 'node:fs';",
    "test('mod', () => {",
    "  appendFileSync(process.env.REC_RUNS_LOG!, 'focused\\n');",
    "  expect(1).toBe(1);",
    "});",
  ].join('\n'));
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'pr head']);
  const head = git(repo, ['rev-parse', 'HEAD']);

  const runScript = (host: string, script: string) => {
    const work = join(root, `work-${host}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    git(root, ['clone', '-q', repo, work]);
    git(work, ['update-ref', 'refs/remotes/origin/main', git(repo, ['rev-parse', 'refs/remotes/origin/main'])]);
    git(work, ['checkout', '-q', '--detach', head]);
    const r = spawnSync('bun', ['-e', script], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, REC_RUNS_LOG: runsLog, REC_TSC_MODE: tscModeFile },
    });
    return { kind: 'done' as const, rc: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ms: 50 };
  };

  return { root, stateRoot, seatState, repo, runsLog, tscModeFile, mainSha1, head, runScript };
}

describe('pregate step recovery (QUALITY-GO-ON-FROM-STEP)', () => {
  test('pollRemote + interruptAttempt preserves finished steps and attempt 2 resumes from unfinished step', () => {
    const f = makeFixtureRepo();
    const store = liveDeskStore(f.stateRoot);
    const kinds = loadJobKinds();
    const now = 1_700_000_000_000;
    const submitted = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '42001', head: f.head } }, now).job;
    store.write({ ...submitted, status: 'running', host: 'spot-1', attempt: 1, startedAt: new Date(now).toISOString(), remoteRun: { id: 'a'.repeat(32), delta: null, launchingUntilMs: now + 60_000 } });

    // Produce real checkpoints from a real partial run on spot-1 (killed during changed-tsc)
    writeFileSync(f.tscModeFile, 'kill', 'utf8');
    const script1 = buildPregateLightScript(null, null, []);
    const work1 = join(f.root, 'work-poll');
    git(f.root, ['clone', '-q', f.repo, work1]);
    git(work1, ['update-ref', 'refs/remotes/origin/main', f.mainSha1]);
    git(work1, ['checkout', '-q', '--detach', f.head]);
    const partialOut = spawnSync('bun', ['-e', script1], {
      cwd: work1,
      encoding: 'utf8',
      env: { ...process.env, REC_RUNS_LOG: f.runsLog, REC_TSC_MODE: f.tscModeFile },
    }).stdout;
    // Simulate pollRemote seeing running + only the first two finished steps (diff-check, focused) before spot-1 is reclaimed
    const stepLines = partialOut.split('\n').filter((l) => l.startsWith(STEP_CHECKPOINT_PREFIX)).slice(0, 2);
    const handle: RemoteHandle = {
      host: 'spot-1',
      id: 'a'.repeat(32),
      timeoutMs: 5000,
      ssh: () => ({ rc: 0, stdout: Buffer.from(`running\n${stepLines.join('\n')}\n`), stderr: Buffer.alloc(0) }),
    };
    const polled = pollRemote({ ...handle, retireMissing: false }, f.head);
    expect(polled.kind).toBe('pending');
    if (polled.kind === 'pending') {
      expect(polled.stepCheckpoints?.map((c) => c.name)).toEqual(['diff-check', 'focused']);
      savePregateStepCheckpoints(f.stateRoot, '42001', f.head, polled.stepCheckpoints ?? []);
    }

    // spot-1 is reclaimed via interruptAttempt -> attempt 2 queued avoiding spot-1
    interruptAttempt(store, store.read(submitted.key)!, {
      nowMs: now + 10_000,
      runnerHost: 'hq',
      alive: () => false,
      kill: () => {},
    });
    const afterInterrupt = store.read(submitted.key)!;
    expect(afterInterrupt.status).toBe('queued');
    expect(afterInterrupt.attempt).toBe(2);
    expect(afterInterrupt.params.avoid_hosts).toBe('spot-1');

    // Attempt 2 runs on spot-2 via runJobOnce -> skips diff-check and focused, runs changed-tsc and public-imports
    store.write({ ...afterInterrupt, status: 'running', host: 'spot-2', startedAt: new Date(now + 15_000).toISOString() });
    writeFileSync(f.tscModeFile, 'pass', 'utf8');
    const done = runJobOnce(f.stateRoot, submitted.key, () => now + 20_000, {
      expectedAttempt: 2,
      execPregateLight: (job, sr, tm) => runPregateLightJob(job, {
        stateRoot: sr,
        seatState: f.seatState,
        timeoutMs: tm,
        ratchet: null,
        ensureCommit: () => ({ ok: true }),
        runRemote: (_h, script) => f.runScript('spot-2', script),
      }),
    });
    expect(done?.status).toBe('done');
    expect(done?.result?.rc).toBe(0);
    const runs = readFileSync(f.runsLog, 'utf8').trim().split('\n');
    // spot-1 ran focused, changed-tsc, public-imports; spot-2 only ran changed-tsc, public-imports (focused was NOT rerun)
    expect(runs).toEqual(['focused', 'changed-tsc', 'public-imports', 'changed-tsc', 'public-imports']);
  });

  test('slot refusal on one host is not saved and the next host compiles', () => {
    const f = makeFixtureRepo();
    const store = liveDeskStore(f.stateRoot);
    const job = submit(store, loadJobKinds(), { kind: 'pregate-light', by: 'test', params: { pr: '42003', head: f.head } }, 1_700_000_000_000).job;
    const run = (host: string, attempt: number) => runPregateLightJob({ ...job, host, attempt }, {
      stateRoot: f.stateRoot, seatState: f.seatState, timeoutMs: 60_000, ratchet: null,
      ensureCommit: () => ({ ok: true }), runRemote: (_h, script) => f.runScript(host, script),
    });
    writeFileSync(f.tscModeFile, 'refuse');
    const first = run('spot-1', 1);
    expect('failed' in first && first.failed).toBe(true);
    expect(loadPregateStepCheckpoints(f.stateRoot, '42003', f.head).map(c => c.name)).not.toContain('changed-tsc');
    writeFileSync(f.tscModeFile, 'pass');
    const second = run('spot-2', 2);
    expect('rc' in second && second.rc).toBe(0);
    expect(readFileSync(f.runsLog, 'utf8').trim().split('\n')).toEqual(['focused', 'changed-tsc', 'public-imports', 'changed-tsc']);
  });

  test('old refusal and failed checkpoints are rejected', () => {
    const root = mkdtempSync(join(tmpdir(), 'pregate-refused-'));
    temps.push(root);
    const head = 'a'.repeat(40);
    const refusal = { name: 'changed-tsc', inputHash: 'b'.repeat(64), step: { name: 'changed-tsc', exit: 1 }, changedTscRaw: 'TSC_SLOT refused host=one reason=no-free-slot' };
    const cpFile = stepCheckpointPath(root, '123', head)!;
    mkdirSync(dirname(cpFile), { recursive: true });
    writeFileSync(cpFile, JSON.stringify({ schema: 1, checkpoints: [refusal] }));
    expect(loadPregateStepCheckpoints(root, '123', head)).toEqual([]);
    expect(parseStepCheckpointsFromStdout(`${STEP_CHECKPOINT_PREFIX}${JSON.stringify(refusal)}`)).toEqual([]);
    const measured = { ...refusal, changedTscRaw: `${refusal.changedTscRaw}\nerror TS1234: real error` };
    expect(parseStepCheckpointsFromStdout(`${STEP_CHECKPOINT_PREFIX}${JSON.stringify(measured)}\n`)).toEqual([]);
  });

  test('registered slot refusal scene retries on the second host', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pregate-slot-scene-'));
    temps.push(root);
    const scene = simWorldScenarios.find(s => s.id === 'QUALITY-GO-ON-AFTER-SLOT-REFUSAL')!;
    expect(scene).toBeDefined();
    expect(readFileSync('src/ux-sim/worlds/packs/fleet/quality-go-on-from-step.yaml', 'utf8')).toContain(scene.id);
    expect(JSON.parse(readFileSync('src/ux-sim/worlds/expect/fleet/quality-go-on-from-step.json', 'utf8')).entries[`fleet/${scene.id}`].expect).toBe('green');
    expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true });
  }, 30_000);

  test('reuses unchanged steps and reruns steps whose inputs changed (origin/main moved)', () => {
    const f = makeFixtureRepo();
    const store = liveDeskStore(f.stateRoot);
    const kinds = loadJobKinds();
    const job: Job = submit(store, kinds, { kind: 'pregate-light', by: 'test', params: { pr: '42002', head: f.head } }, 1_700_000_000_000).job;

    writeFileSync(f.tscModeFile, 'kill', 'utf8');
    const r1 = runPregateLightJob({ ...job, host: 'spot-1', attempt: 1 }, {
      stateRoot: f.stateRoot, seatState: f.seatState, timeoutMs: 60_000, ratchet: null,
      ensureCommit: () => ({ ok: true }), runRemote: (_h, s) => f.runScript('spot-1', s),
    });
    expect('failed' in r1 && r1.failed).toBe(true);

    writeFileSync(f.tscModeFile, 'pass', 'utf8');
    const r2 = runPregateLightJob({ ...job, host: 'spot-2', attempt: 2 }, {
      stateRoot: f.stateRoot, seatState: f.seatState, timeoutMs: 60_000, ratchet: null,
      ensureCommit: () => ({ ok: true }), runRemote: (_h, s) => f.runScript('spot-2', s),
    });
    expect('rc' in r2 && r2.rc).toBe(0);
    expect(readFileSync(f.runsLog, 'utf8').trim().split('\n')).toEqual(['focused', 'changed-tsc', 'public-imports', 'changed-tsc']);

    // Advance origin/main -> mainSha input changes for focused, changed-tsc, public-imports
    git(f.repo, ['checkout', '-q', f.mainSha1]);
    put(f.repo, 'docs/extra.md', 'moved\n');
    git(f.repo, ['add', 'docs/extra.md']);
    git(f.repo, ['commit', '-q', '-m', 'advance main']);
    git(f.repo, ['update-ref', 'refs/remotes/origin/main', git(f.repo, ['rev-parse', 'HEAD'])]);

    const r3 = runPregateLightJob({ ...job, host: 'spot-3', attempt: 3 }, {
      stateRoot: f.stateRoot, seatState: f.seatState, timeoutMs: 60_000, ratchet: null,
      ensureCommit: () => ({ ok: true }), runRemote: (_h, s) => f.runScript('spot-3', s),
    });
    expect('rc' in r3 && r3.rc).toBe(0);
    expect(readFileSync(f.runsLog, 'utf8').trim().split('\n')).toEqual([
      'focused', 'changed-tsc', 'public-imports',
      'changed-tsc',
      'focused', 'changed-tsc', 'public-imports',
    ]);
  });

  test('malformed checkpoint lines, corrupted files, killed steps, and concurrent saves fail closed and never lose records', () => {
    const root = mkdtempSync(join(tmpdir(), 'pregate-cp-edge-'));
    temps.push(root);
    const head = 'a'.repeat(40);

    // Malformed stdout lines + killed/timedOut steps are ignored
    const killedCp: PregateStepCheckpoint = { name: 'changed-tsc', inputHash: 'b'.repeat(64), step: { name: 'changed-tsc', exit: 1, signal: 'SIGKILL' } };
    const timedOutCp: PregateStepCheckpoint = { name: 'ratchet', inputHash: 'c'.repeat(64), step: { name: 'ratchet', exit: 1, timedOut: true } };
    const validCp: PregateStepCheckpoint = { name: 'diff-check', inputHash: 'd'.repeat(64), step: { name: 'diff-check', exit: 0 }, output: '' };
    const stdout = [
      `${STEP_CHECKPOINT_PREFIX}{broken json`,
      `${STEP_CHECKPOINT_PREFIX}${JSON.stringify(killedCp)}`,
      `${STEP_CHECKPOINT_PREFIX}${JSON.stringify(timedOutCp)}`,
      `${STEP_CHECKPOINT_PREFIX}${JSON.stringify(validCp)}`,
    ].join('\n') + '\n';
    expect(parseStepCheckpointsFromStdout(stdout)).toEqual([validCp]);

    // Corrupted checkpoint file on disk fails closed
    const cpFile = stepCheckpointPath(root, '123', head)!;
    mkdirSync(dirname(cpFile), { recursive: true });
    writeFileSync(cpFile, '{not-valid-json', 'utf8');
    expect(loadPregateStepCheckpoints(root, '123', head)).toEqual([]);

    // Concurrent/sequential saves merge by step name without losing records
    const cp2: PregateStepCheckpoint = { name: 'focused', inputHash: 'e'.repeat(64), step: { name: 'focused', exit: 0 }, output: '1 pass' };
    savePregateStepCheckpoints(root, '123', head, [validCp, killedCp]);
    savePregateStepCheckpoints(root, '123', head, [cp2]);
    expect(loadPregateStepCheckpoints(root, '123', head).map((c) => c.name).sort()).toEqual(['diff-check', 'focused']);
    expect(existsSync(`${cpFile}.lock`)).toBe(false);
  });
});

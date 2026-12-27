import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GATE_POD_ENV_BASELINE, withGateTestEnv } from '../../../../scripts/lib/gate-test-env.js';
import { classifyGateEnvDeficit } from '../../../self-implement/gate-env-retry.js';
import { dispatchOnce, fileDeskStore, finish, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { buildPregateLightScript, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { pregateLaneDir, writePregateReceipt } from '../../../kit/receipt/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HEAD_A = 'a'.repeat(40);
const HEAD_B = 'b'.repeat(40);
const HEAD_C = 'c'.repeat(40);
const HEAD_D = 'd'.repeat(40);

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });

  // 1. Spot vs peer-fixed environment parity via scripts/lib/gate-test-env.ts#withGateTestEnv
  const spotHome = join(ctx.universeRoot, 'spot-home');
  const spotStateTmp = join(spotHome, '.elanous', 'elans', 'runs', 'r1', 'tmp');
  const spotEnv = withGateTestEnv({
    NODE_ENV: 'test',
    HOME: spotHome,
    LANG: 'C',
    LC_ALL: 'C',
    TMPDIR: spotStateTmp,
    PATH: '/usr/bin:/bin',
  });
  for (const [k, v] of Object.entries(GATE_POD_ENV_BASELINE)) {
    if (spotEnv[k] !== v) return fail('spot-env-baseline-mismatch', { key: k, expected: v, actual: spotEnv[k] });
  }
  if (spotEnv.TMPDIR === spotStateTmp || spotEnv.TMPDIR?.includes('.elanous')) {
    return fail('spot-tmpdir-in-state-root', { tmpdir: spotEnv.TMPDIR });
  }
  if (spotEnv.GIT_TERMINAL_PROMPT !== '0') {
    return fail('spot-git-terminal-prompt', { value: spotEnv.GIT_TERMINAL_PROMPT });
  }

  // Real pregate-light script embeds GATE_POD_ENV_BASELINE so spot & peer-fixed run with identical locale/TZ/fake-LLM
  const pregateScript = buildPregateLightScript(null, null, []);
  if (!pregateScript.includes('ELANOUS_TEST_FAKE_LLM') || !pregateScript.includes('C.UTF-8')) {
    return fail('pregate-script-missing-env-baseline', { hasFakeLlm: pregateScript.includes('ELANOUS_TEST_FAKE_LLM') });
  }

  // 2. E1: spot RED + peer-fixed GREEN -> infra classification + desk requeue
  const spotOnlyRed = classifyGateEnvDeficit({
    passed: false,
    log: 'doctor-cli.test.ts failed on spot',
    hostParity: { hostKind: 'spot', peerPassed: true },
  });
  ctx.recorder.event('spot-only-red-classified', spotOnlyRed);
  if (!spotOnlyRed.envDeficit || spotOnlyRed.kind !== 'infrastructure-failure') {
    return fail('spot-only-red-not-infra', spotOnlyRed);
  }

  // 3. E1: both RED -> stays failed (not infra)
  const bothRed = classifyGateEnvDeficit({
    passed: false,
    log: '[test] 1 fail: expected 2 got 3',
    hostParity: { hostKind: 'spot', peerPassed: false },
  });
  ctx.recorder.event('both-red-classified', bothRed);
  if (bothRed.envDeficit) {
    return fail('both-red-misclassified-as-infra', bothRed);
  }

  // 4. Edge: unknown peer or introduced > 0 never becomes infra
  const unknownPeer = classifyGateEnvDeficit({
    passed: false,
    log: '[test] 1 fail',
    hostParity: { hostKind: 'spot' },
  });
  if (unknownPeer.envDeficit) return fail('unknown-peer-misclassified', unknownPeer);

  const introducedRed = classifyGateEnvDeficit({
    passed: false,
    log: 'spot failure',
    reflectGateFacts: { introduced: 1 },
    hostParity: { hostKind: 'spot', peerPassed: true },
  });
  if (introducedRed.envDeficit || introducedRed.reason !== 'introduced') {
    return fail('introduced-red-misclassified', introducedRed);
  }

  // 5. E1: after repair, spot alone GREEN -> passed
  const spotGreen = classifyGateEnvDeficit({
    passed: true,
    hostParity: { hostKind: 'spot' },
  });
  if (spotGreen.envDeficit || spotGreen.reason !== 'passed') {
    return fail('spot-green-misclassified', spotGreen);
  }

  // 6. U1: inject synthetic verdict into gate-desk and observe infra-requeue vs permanent failure
  const deskRoot = mkdtempSync(join(tmpdir(), 'spot-parity-desk-'));
  try {
    let now = 1_700_000_000_000;
    const store = fileDeskStore(deskRoot, () => now);
    const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const launchedHosts: string[] = [];
    let peerFree = 0;
    const deps = {
      nowMs: now,
      runnerHost: 'controller',
      alive: () => true,
      kill: () => {},
      room: () => [{ host: 'worker-spot', free: 1 }, ...(peerFree > 0 ? [{ host: 'peer-fixed', free: peerFree }] : [])],
      registryHosts: () => new Set(['worker-spot', 'peer-fixed']),
      launch: (job: { key: string; host?: string }) => {
        launchedHosts.push(job.host ?? '');
        return 1000 + launchedHosts.length;
      },
    };

    // Job A: worker-spot RED + fixed-peer GREEN -> real runPregateLightJob classifies infra -> desk requeues & relocates to fixed-peer
    const seatState = join(deskRoot, 'seat-state');
    const hostKind = (h: string): 'spot' | 'fixed' | undefined => (h === 'worker-spot' ? 'spot' : h === 'peer-fixed' ? 'fixed' : undefined);
    const peerGreenDir = join(pregateLaneDir('PREGATE-GREEN', seatState), `46950-${HEAD_A.slice(0, 12)}-peer-fixed`);
    writePregateReceipt(peerGreenDir, {
      pr: 46950,
      head: HEAD_A,
      host: 'peer-fixed',
      status: 'LIGHT_PASS_NOT_FULL_GATE',
      steps: [{ name: 'focused', exit: 0 }],
      focused: ['src/a.test.ts'],
    }, { pr: 46950, head: HEAD_A, host: 'peer-fixed', status: 'LIGHT_PASS_NOT_FULL_GATE' });

    const subA = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46950', head: HEAD_A } }, now);
    dispatchOnce(store, kinds, { ...deps, nowMs: (now += 1000) });
    const runningA = store.read(subA.job.key)!;
    const outcomeA = runPregateLightJob(runningA, {
      stateRoot: deskRoot,
      seatState,
      timeoutMs: 30_000,
      ratchet: null,
      hostKind,
      ensureCommit: () => ({ ok: true }),
      runRemote: () => ({
        kind: 'done',
        rc: 1,
        stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({
          head: HEAD_A,
          grade: 'L2',
          focused: ['src/a.test.ts'],
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 1 }],
          failure: 'focused',
          failureTail: '1 fail on spot host',
        })}\n__GATE_DESK_PREGATE_END__`,
        stderr: '',
      }),
    });
    if (!('failed' in outcomeA) || !outcomeA.failed || !outcomeA.why?.startsWith('infra gate-env-parity on ')) {
      return fail('real-pregate-did-not-classify-spot-parity-infra', outcomeA);
    }
    finish(store, subA.job.key, runningA.attempt, outcomeA, (now += 1000));
    peerFree = 1;
    const requeuedA = dispatchOnce(store, kinds, { ...deps, nowMs: (now += 1000) });
    peerFree = 0;
    const jobA = store.read(subA.job.key);
    ctx.recorder.event('desk-spot-only-red', { infraRequeued: requeuedA.infraRequeued, status: jobA?.status, attempt: jobA?.attempt, host: jobA?.host });
    if (!requeuedA.infraRequeued?.some((r) => r.key === subA.job.key && r.avoid === '') || jobA?.attempt !== 2 || jobA?.host !== 'peer-fixed') {
      return fail('desk-did-not-requeue-spot-infra', { requeuedA, jobA });
    }

    // Job B: both RED -> stays failed (not requeued) via real runPregateLightJob
    const peerRedDir = join(pregateLaneDir('PREGATE-RED', seatState), `46988-${HEAD_B.slice(0, 12)}-peer-fixed`);
    writePregateReceipt(peerRedDir, {
      pr: 46988,
      head: HEAD_B,
      host: 'peer-fixed',
      status: 'RED',
      steps: [{ name: 'focused', exit: 1 }],
      focused: ['src/b.test.ts'],
      failure: 'focused',
    }, { pr: 46988, head: HEAD_B, host: 'peer-fixed', status: 'RED' });
    // Conflicting same-head green must not override the fixed peer's red.
    const peerGreenB = join(pregateLaneDir('PREGATE-GREEN', seatState), `46988-${HEAD_B.slice(0, 12)}-peer-fixed`);
    writePregateReceipt(peerGreenB, { pr: 46988, head: HEAD_B, host: 'peer-fixed', status: 'LIGHT_PASS_NOT_FULL_GATE', focused: ['src/b.test.ts'], steps: [{ name: 'focused', exit: 0 }] });
    const subB = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46988', head: HEAD_B } }, (now += 1000));
    dispatchOnce(store, kinds, { ...deps, nowMs: (now += 1000) });
    const runningB = store.read(subB.job.key)!;
    const outcomeB = runPregateLightJob(runningB, {
      stateRoot: deskRoot,
      seatState,
      timeoutMs: 30_000,
      ratchet: null,
      hostKind,
      ensureCommit: () => ({ ok: true }),
      runRemote: () => ({
        kind: 'done',
        rc: 1,
        stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({
          head: HEAD_B,
          grade: 'L2',
          focused: ['src/b.test.ts'],
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 1 }],
          failure: 'focused',
          failureTail: '1 fail on both hosts',
        })}\n__GATE_DESK_PREGATE_END__`,
        stderr: '',
      }),
    });
    if ('busy' in outcomeB) return fail('unexpected-busy-b', outcomeB);
    finish(store, subB.job.key, runningB.attempt, outcomeB, (now += 1000));
    const requeuedB = dispatchOnce(store, kinds, { ...deps, nowMs: (now += 1000) });
    const jobB = store.read(subB.job.key);
    if (requeuedB.infraRequeued?.some((r) => r.key === subB.job.key) || jobB?.status !== 'done' || jobB?.result?.rc !== 1) {
      return fail('desk-requeued-real-failure', { requeuedB, jobB });
    }

    // Job D: unknown peer (no peer receipt) -> stays failed (never becomes infra/requeued)
    const subD = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46989', head: HEAD_D } }, (now += 1000));
    dispatchOnce(store, kinds, { ...deps, nowMs: (now += 1000) });
    const runningD = store.read(subD.job.key)!;
    const outcomeD = runPregateLightJob(runningD, {
      stateRoot: deskRoot,
      seatState,
      timeoutMs: 30_000,
      ratchet: null,
      hostKind,
      ensureCommit: () => ({ ok: true }),
      runRemote: () => ({
        kind: 'done',
        rc: 1,
        stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({
          head: HEAD_D,
          grade: 'L2',
          focused: ['src/d.test.ts'],
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 1 }],
          failure: 'focused',
          failureTail: '1 fail with no peer receipt',
        })}\n__GATE_DESK_PREGATE_END__`,
        stderr: '',
      }),
    });
    if ('busy' in outcomeD) return fail('unexpected-busy-d', outcomeD);
    finish(store, subD.job.key, runningD.attempt, outcomeD, (now += 1000));
    const requeuedD = dispatchOnce(store, kinds, { ...deps, nowMs: (now += 1000) });
    const jobD = store.read(subD.job.key);
    if (requeuedD.infraRequeued?.some((r) => r.key === subD.job.key) || jobD?.status !== 'done' || jobD?.result?.rc !== 1) {
      return fail('desk-requeued-unknown-peer', { requeuedD, jobD });
    }

    // Job C: synthetic green on a spot host enters the real receipt and desk paths
    const subC = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '46899', head: HEAD_C } }, (now += 1000));
    dispatchOnce(store, kinds, { ...deps, nowMs: (now += 1000) });
    const runningC = store.read(subC.job.key)!;
    const greenC = runPregateLightJob(runningC, {
      stateRoot: deskRoot, seatState, timeoutMs: 30_000, ratchet: null, hostKind,
      ensureCommit: () => ({ ok: true }),
      runRemote: () => ({ kind: 'done', rc: 0, stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({ head: HEAD_C, grade: 'L2', focused: ['src/c.test.ts'], steps: [{ name: 'focused', exit: 0 }] })}\n__GATE_DESK_PREGATE_END__`, stderr: '' }),
    });
    if ('busy' in greenC) return fail('unexpected-busy-c', greenC);
    finish(store, subC.job.key, runningC.attempt, greenC, (now += 1000));
    const jobC = store.read(subC.job.key);
    if (!('rc' in greenC) || greenC.rc !== 0 || jobC?.status !== 'done' || jobC.result?.rc !== 0) {
      return fail('desk-spot-green-not-done', { jobC });
    }
  } finally {
    rmSync(deskRoot, { recursive: true, force: true });
  }

  // 7. Real ratchet child env parity under conflicting remote process.env
  const ratchetRepo = mkdtempSync(join(tmpdir(), 'pregate-ratchet-env-'));
  try {
    const gitExec = (args: string[]) => {
      const r = spawnSync('git', args, { cwd: ratchetRepo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    gitExec(['init', '-q']);
    gitExec(['config', 'user.name', 'sim']);
    gitExec(['config', 'user.email', 'sim@invalid']);
    mkdirSync(join(ratchetRepo, 'scripts', 'ratchets'), { recursive: true });
    const envCaptureFile = join(ratchetRepo, 'ratchet-child-env.json');
    writeFileSync(join(ratchetRepo, 'probe-env.js'), `require('node:fs').writeFileSync(${JSON.stringify(envCaptureFile)}, JSON.stringify({ TZ: process.env.TZ, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, ELANOUS_TEST_FAKE_LLM: process.env.ELANOUS_TEST_FAKE_LLM }));\n`);
    writeFileSync(join(ratchetRepo, 'package.json'), JSON.stringify({
      name: 'ratchet-env-probe',
      scripts: {
        'test:deterministic': 'bun probe-env.js',
      },
    }));
    writeFileSync(join(ratchetRepo, 'scripts', 'ratchets', 'always-ratchets.test.ts'), 'export {};\n');
    writeFileSync(join(ratchetRepo, 'scripts', 'ci-public-export-import-gate.ts'), '// --new-since\nprocess.exit(0);\n');
    gitExec(['add', '-A']);
    gitExec(['commit', '-q', '-m', 'base']);
    const baseSha = gitExec(['rev-parse', 'HEAD']);
    gitExec(['update-ref', 'refs/remotes/origin/main', baseSha]);
    writeFileSync(join(ratchetRepo, 'README.md'), 'head change\n');
    gitExec(['add', 'README.md']);
    gitExec(['commit', '-q', '-m', 'head']);

    const ratchetScript = buildPregateLightScript({ tests: ['scripts/ratchets/always-ratchets.test.ts'], timeoutSec: 30 }, null, []);
    const conflictRun = spawnSync('bun', ['-e', ratchetScript], {
      cwd: ratchetRepo,
      encoding: 'utf8',
      env: {
        ...process.env,
        TZ: 'Asia/Seoul',
        LANG: 'ko_KR.UTF-8',
        LC_ALL: 'ko_KR.UTF-8',
        ELANOUS_TEST_FAKE_LLM: '0',
      },
    });
    if (conflictRun.status !== 0) {
      return fail('ratchet-env-probe-failed', { status: conflictRun.status, stdout: conflictRun.stdout, stderr: conflictRun.stderr });
    }
    const observedEnv = JSON.parse(readFileSync(envCaptureFile, 'utf8')) as Record<string, unknown>;
    ctx.recorder.event('ratchet-child-env', observedEnv);
    for (const [k, v] of Object.entries(GATE_POD_ENV_BASELINE)) {
      if (observedEnv[k] !== v) {
        return fail('ratchet-child-env-overridden', { key: k, expected: v, actual: observedEnv[k], observedEnv });
      }
    }
  } finally {
    rmSync(ratchetRepo, { recursive: true, force: true });
  }

  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-GATE-ENV-PARITY-PROOF',
  title: 'Synthetic spot and fixed-host verdicts through the real gate desk',
  run,
}];

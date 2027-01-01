// ELS-ORPHAN-HOLDER-REAP-REST-PROBE-TEARDOWN — Probe and scratch-root test helpers leave no test-created holders after teardown
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { holderMetaPath, holdersDir, saveHolderMeta } from '../../../els/holder.js';
import { liveStateRootHolders, reapStateRootHolders } from '../../../els/test-support/els-process-guard.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

const isAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

function spawnDetachedProbeHolder(stateRoot: string, paneId: string, ignoreTerm = false): number {
  mkdirSync(holdersDir(stateRoot), { recursive: true });
  const script = join(stateRoot, `${paneId}-holder.ts`);
  writeFileSync(
    script,
    ignoreTerm
      ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);\n"
      : "process.on('SIGTERM', () => process.exit(0)); setInterval(() => {}, 1000);\n",
  );
  const proc = Bun.spawn([process.execPath, script], { detached: true, stdio: ['ignore', 'ignore', 'ignore'] });
  proc.unref();
  saveHolderMeta(holderMetaPath(stateRoot, paneId), {
    paneId,
    ptyId: `h:${paneId}`,
    pid: proc.pid,
    holderPid: proc.pid,
    cwd: stateRoot,
    command: ['cat'],
    title: paneId,
    socketPath: join(holdersDir(stateRoot), `${paneId}.sock`),
    startedAt: Date.now(),
    cols: 80,
    rows: 24,
  });
  return proc.pid;
}

// Exercise the actual test file: its module initialization runs panesRunHere and Bun invokes
// its registered afterEach. Put synthetic holders into the roots the helpers really create,
// and retain their PIDs independently of the metadata that teardown removes.
async function exerciseCliHelpers(seed: number): Promise<string | undefined> {
  // Leave room for this root and simCli's elt-XXXXXX: the CLI falls back to /tmp
  // when its TMPDIR exceeds 40 characters, which would hide roots from this probe.
  const parent = join(tmpdir(), 'pt-scene-XXXXXX', 'elt-XXXXXX').length <= 40 ? tmpdir() : '/tmp';
  const tmp = mkdtempSync(join(parent, 'pt-scene-'));
  const pids: number[] = [];
  const seen = new Set<string>();
  let probeListeningAt = 0;
  const child = Bun.spawn([process.execPath, 'test', 'src/cli/els-cli.test.ts', '-t', 'no server: the CLI says so and writes nothing'], {
    cwd: REPO_ROOT, env: { ...process.env, TMPDIR: tmp, KEEP_TEST_TMP: '1' }, stdout: 'ignore', stderr: 'pipe',
  });
  const stderr = new Response(child.stderr).text();
  let finished = false;
  const exited = child.exited.then((code) => { finished = true; return code; });
  const deadline = Date.now() + 180_000;
  try {
    while (!finished && Date.now() < deadline) {
      for (const elt of readdirSync(tmp, { withFileTypes: true })) {
        if (!elt.isDirectory() || !elt.name.startsWith('elt-')) continue;
        const parent = join(tmp, elt.name);
        for (const dir of readdirSync(parent, { withFileTypes: true })) {
          if (!dir.isDirectory() || (!dir.name.startsWith('els-probe-') && !dir.name.startsWith('els-none-'))) continue;
          const state = join(parent, dir.name);
          const kind = dir.name.startsWith('els-probe-') ? 'probe' : 'scratch';
          if (seen.has(kind)) continue;
          // Wait for the probe server to bind: its startup orphan sweep precedes
          // the pane request, and would otherwise consume the injected holder.
          if (kind === 'probe') {
            if (!existsSync(join(state, 'els', 'els.sock'))) continue;
            if (!probeListeningAt) probeListeningAt = Date.now();
            if (Date.now() - probeListeningAt < 1500) continue;
          }
          pids.push(spawnDetachedProbeHolder(state, `scene-${seed}-${kind}`));
          seen.add(kind);
        }
      }
      await Bun.sleep(25);
    }
    if (!finished) { child.kill('SIGKILL'); await exited; return 'expected CLI test to finish; observed timeout'; }
    const code = await exited;
    if (code !== 0) return `expected CLI test exit 0; observed ${code}: ${(await stderr).slice(-2000)}`;
    if (seen.size !== 2) return `expected probe and scratch roots with injected holders; observed ${JSON.stringify([...seen])}`;
    const live = pids.map((pid, index) => ({ pid, kind: [...seen][index] })).filter(({ pid }) => isAlive(pid));
    if (live.length) return `expected zero holders after real probe and afterEach teardown; observed live PIDs ${JSON.stringify(live)}`;
    return undefined;
  } finally {
    if (!finished) { child.kill('SIGKILL'); await exited; }
    for (const pid of pids) if (isAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function runProbeTeardown(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, `probe-teardown-s${ctx.seed}-${ctx.engine}`);
  const probeRoot = join(root, 'els-probe');
  const scratchA = join(root, 'scratch-a');
  const scratchB = join(root, 'scratch-b');
  mkdirSync(root, { recursive: true });

  const spawnedPids: number[] = [];
  try {
    // 1. E1: verify previously delivered ELS-ORPHAN-HOLDER-REAP guard remains intact.
    const orphanTestSrc = readFileSync(join(REPO_ROOT, 'src/els/orphan-serve-reap.test.ts'), 'utf8');
    if (!orphanTestSrc.includes('guardElsProcesses()') || !orphanTestSrc.includes('reapElsProcesses()')) {
      return simWorldFailure('e1-orphan-serve-reap-guard-missing', 'src/els/orphan-serve-reap.test.ts missing guardElsProcesses/reapElsProcesses');
    }

    // 2. Verify src/cli/els-cli.test.ts wires reapStateRootHolders into both probe (panesRunHere) and scratch-root (afterEach).
    const cliTestSrc = readFileSync(join(REPO_ROOT, 'src/cli/els-cli.test.ts'), 'utf8');
    const probeIdx = cliTestSrc.indexOf('async function panesRunHere()');
    const probeEndIdx = cliTestSrc.indexOf('const PANES_RUN_HERE', probeIdx);
    const probeBody = probeIdx >= 0 && probeEndIdx > probeIdx ? cliTestSrc.slice(probeIdx, probeEndIdx) : '';
    if (!probeBody.includes('reapStateRootHolders(state)')) {
      return simWorldFailure('c1-probe-helper-missing-reap-wiring', 'panesRunHere() in src/cli/els-cli.test.ts does not call reapStateRootHolders(state)');
    }
    const afterEachIdx = cliTestSrc.indexOf('afterEach(');
    const afterEachEndIdx = cliTestSrc.indexOf('});', afterEachIdx);
    const afterEachBody = afterEachIdx >= 0 && afterEachEndIdx > afterEachIdx ? cliTestSrc.slice(afterEachIdx, afterEachEndIdx) : '';
    if (!afterEachBody.includes('reapStateRootHolders(')) {
      return simWorldFailure('c1-scratch-root-helper-missing-reap-wiring', 'afterEach() in src/cli/els-cli.test.ts does not call reapStateRootHolders');
    }

    // 3. C1 (probe helper): spawn a detached holder under probeRoot, tear down, verify 0 holders left.
    const probePid = spawnDetachedProbeHolder(probeRoot, 'probe-pane', false);
    spawnedPids.push(probePid);
    if (liveStateRootHolders(probeRoot).length !== 1) {
      return simWorldFailure('c1-probe-holder-not-detected', JSON.stringify(liveStateRootHolders(probeRoot)));
    }
    const probeReaped = await reapStateRootHolders(probeRoot, 500);
    if (probeReaped.length !== 1 || probeReaped[0] !== probePid || isAlive(probePid) || liveStateRootHolders(probeRoot).length !== 0) {
      return simWorldFailure('c1-probe-teardown-left-holder', JSON.stringify({ probePid, probeReaped, alive: isAlive(probePid) }));
    }
    if ((await reapStateRootHolders(probeRoot, 100)).length !== 0) {
      return simWorldFailure('c1-probe-repeated-reap-nonzero', 'expected [] on repeated reap');
    }
    ctx.recorder.event('c1.probe-teardown', { probePid, remaining: 0 });

    // 4. C1 (scratch-root helper): multiple scratch roots, SIGTERM-ignoring holder + corrupt/snap edge files, mid-test failure.
    const pidA = spawnDetachedProbeHolder(scratchA, 'scratch-a1', false);
    const pidB = spawnDetachedProbeHolder(scratchB, 'scratch-b1', true);
    spawnedPids.push(pidA, pidB);
    writeFileSync(join(holdersDir(scratchB), 'corrupt.json'), '{broken');
    writeFileSync(join(holdersDir(scratchB), 'scratch-b1.snap.json'), '{"version":1}');

    let midTestFailed = false;
    try {
      throw new Error('synthetic mid-test failure');
    } catch {
      midTestFailed = true;
    } finally {
      await Promise.all([reapStateRootHolders(scratchA, 250), reapStateRootHolders(scratchB, 250)]);
    }
    if (!midTestFailed || isAlive(pidA) || isAlive(pidB) || liveStateRootHolders(scratchA).length !== 0 || liveStateRootHolders(scratchB).length !== 0) {
      return simWorldFailure('c1-scratch-teardown-left-holders', JSON.stringify({ pidAAlive: isAlive(pidA), pidBAlive: isAlive(pidB) }));
    }
    ctx.recorder.event('c1.scratch-teardown', { pidA, pidB, remaining: 0 });
    const actualHelpersFailure = await exerciseCliHelpers(ctx.seed);
    if (actualHelpersFailure) return simWorldFailure('c1-real-helper-teardown', actualHelpersFailure);
    ctx.recorder.event('c1.real-helper-teardown', { remaining: 0 });
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: 1 });
    return { ok: true };
  } finally {
    for (const pid of spawnedPids) {
      if (isAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
    }
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-ORPHAN-HOLDER-REAP-REST-PROBE-TEARDOWN',
    title: 'Probe and scratch-root test helpers leave no test-created holders after teardown',
    run: runProbeTeardown,
  },
];

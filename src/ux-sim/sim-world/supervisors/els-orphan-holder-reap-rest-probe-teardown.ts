// ELS-ORPHAN-HOLDER-REAP-REST-PROBE-TEARDOWN — Probe and scratch-root test helpers leave no test-created holders after teardown
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

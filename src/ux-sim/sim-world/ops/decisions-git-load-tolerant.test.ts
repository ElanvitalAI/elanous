import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorld, destroyWorld, executeWorldScenario } from '../../world.js';
import { loadRunLedger, runLedgerDir } from '../../../self-implement/run-ledger.js';
import {
  createIsolatedDecisionGitUniverse,
  runDecisionRaiseWithGitDelay,
} from './decisions-git-load-tolerant.js';

test('writes a synthetic decision.raise through the isolated event handler', async () => {
  const root = mkdtempSync(join(tmpdir(), 'decision-event-world-'));
  const previousRoot = getTestStateRoot();
  const previousSandbox = process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED;
  setTestStateRoot(root);
  const worldFile = join(root, 'world.yaml');
  const scenarioFile = join(root, 'scenario.yaml');
  writeFileSync(worldFile, `world: night-train\nseed: 7\ndevices: [fake-clock]\nevents:\n  - { at: '+5m', id: EV-0042 }\ninjections:\n  - at: '+1m'\n    ledger:\n      - event: decision.raise\n        data: { type: decision.raise, outcome: raised, delaySeconds: 0, decisionId: synthetic-decision }\n`);
  writeFileSync(scenarioFile, `world: night-train\nsteps:\n  - inject: { id: EV-0042, version: '0.2.45' }\n  - observe: release-readiness\nexpect:\n  livePidLock: { ready: false, reason: already-running }\n  deadPidLock: { ready: true, reason: ready }\n`);
  let world: Awaited<ReturnType<typeof createWorld>> | undefined;
  try {
    world = await createWorld(worldFile);
    process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED = '1';
    const result = await executeWorldScenario(world, scenarioFile);
    expect(result.pass).toBe(true);
    const receipt = result.recovery?.injections[0];
    expect(receipt?.ledgerRows).toBe(1);
    expect(world.root.startsWith(`${realpathSync(root)}/sim/`)).toBe(true);
    const rows = loadRunLedger(receipt!.runId, runLedgerDir(world.root));
    expect(rows).toHaveLength(1);
    expect(rows![0]).toMatchObject({ event: 'decision.raise', data: {
      type: 'decision.raise', outcome: 'raised', delaySeconds: 0,
      decisionId: 'synthetic-decision', injected: true, level: 'L0', injectionId: receipt!.injectionId,
    } });
  } finally {
    if (world) await destroyWorld(world);
    setTestStateRoot(previousRoot ?? null);
    if (previousSandbox === undefined) delete process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED;
    else process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED = previousSandbox;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('records the real slow ledger outcome against a known origin/main ref', () => {
  const universe = createIsolatedDecisionGitUniverse();
  try {
    const expectedRef = execFileSync('git', ['-C', universe.repoRootA, 'rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
    const executedHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const observedOriginMain = execFileSync('git', ['rev-parse', 'origin/main'], { encoding: 'utf8' }).trim();
    const { result } = runDecisionRaiseWithGitDelay(universe, universe.repoRootA, 1.5);
    console.log(JSON.stringify({ executedHead, observedOriginMain, delayMs: 1500, cwd: universe.repoRootA, expectedRef, actualBaselineRef: result.ok ? 'unverified' : null, verdict: result.ok ? 'raised-baseline-unverified' : 'raise-failed', actualEntry: result.entry ?? null, result }));
    expect(expectedRef).toMatch(/^[0-9a-f]{40}$/);
    expect(result.ok).toBe(false);
    expect(result.errorMessage).toBe('unable to read origin/main ref for decision version metadata');
    expect(result.ledgerLineCount).toBe(0);
  } finally {
    universe.cleanup();
  }
}, 30_000);

// Before changes, at origin/main 76d6a1b7841a08cbc3b7e360469d16dd84b0bf81:
// bun test src/ux-sim/sim-world/ops/decisions-git-load-tolerant.test.ts
// 1 pass; 0 fail; 14 expect() calls; exit 0.
// Direct 1500ms probe: {"ok":false,"ledgerLineCount":0,"errorMessage":"unable to read origin/main ref for decision version metadata"}.
// This is a failed raise, not evidence of a raised decision missing a baseline ref.
test('DECISIONS-GIT-TIMEOUT-LOAD-1 baseline: 1.5s git read times out at 1000ms in DecisionLedger.raise on origin/main', () => {
  const universe = createIsolatedDecisionGitUniverse();
  try {
    // 1. Uncached slow git read (1.5s) fails on origin/main because spawnSync timeout is 1000ms.
    const slowUncached = runDecisionRaiseWithGitDelay(universe, universe.repoRootA, 1.5);
    expect(slowUncached.result.ok).toBe(false);
    expect(slowUncached.result.errorMessage).toBe('unable to read origin/main ref for decision version metadata');
    expect(slowUncached.result.ledgerLineCount).toBe(0);
    expect(slowUncached.event).toEqual({
      type: 'decision.raise',
      outcome: 'error',
      delaySeconds: 1.5,
      errorMessage: 'unable to read origin/main ref for decision version metadata',
    });

    // 2. Fast git read (0s) succeeds and persists a real raised card with origin/main metadata.
    const fastWarm = runDecisionRaiseWithGitDelay(universe, universe.repoRootA, 0, {
      refs: ['test:decisions-git-fast'],
    });
    expect(fastWarm.result.ok).toBe(true);
    expect(fastWarm.result.entry?.version).toEqual({
      released: null,
      dev: '0.4.9',
      codename: null,
    });
    expect(fastWarm.result.ledgerLineCount).toBe(1);
    expect(fastWarm.event).toEqual({
      type: 'decision.raise',
      outcome: 'raised',
      delaySeconds: 0,
      decisionId: fastWarm.result.entry!.id,
    });

    // 3. Even after repoRootA succeeded once, a fresh DecisionLedger instance on repoRootA or repoRootB
    //    has no shared cwd-scoped cache on origin/main and fails again under a 1.5s git read.
    const secondInstanceAfterWarm = runDecisionRaiseWithGitDelay(universe, universe.repoRootA, 1.5);
    expect(secondInstanceAfterWarm.result.ok).toBe(false);
    expect(secondInstanceAfterWarm.result.errorMessage).toBe(
      'unable to read origin/main ref for decision version metadata',
    );
    expect(secondInstanceAfterWarm.result.ledgerLineCount).toBe(1);

    // A successful read in repoRootA must not make a slow read in repoRootB succeed.
    const otherCwdSlow = runDecisionRaiseWithGitDelay(universe, universe.repoRootB, 1.5);
    expect(otherCwdSlow.result.ok).toBe(false);
    expect(otherCwdSlow.result.errorMessage).toBe('unable to read origin/main ref for decision version metadata');
    expect(otherCwdSlow.result.ledgerLineCount).toBe(1);

    // 4. Separate repoRootB resolves its own package version (cwd isolation) when fast.
    const otherCwdFast = runDecisionRaiseWithGitDelay(universe, universe.repoRootB, 0, {
      refs: ['test:decisions-git-cwd-b'],
    });
    expect(otherCwdFast.result.ok).toBe(true);
    expect(otherCwdFast.result.entry?.version).toEqual({
      released: null,
      dev: '0.4.10',
      codename: null,
    });
    expect(otherCwdFast.result.ledgerLineCount).toBe(2);
  } finally {
    universe.cleanup();
  }
}, 30_000);

import { existsSync, mkdirSync, mkdtempSync, readlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { extractGateTestFailures, withBaselineWorktree } from '../../../self-implement/gate-baseline.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic landing facts exercise the real admission path; live pregate is measured separately by HQ.
const PR = 64128;
const REPAIRED_HEAD = '0ce160a74bafbf94e32435d63e5aacae8dc0e990';
const OLD_HEAD = '529ca9a6068add0aa7728f5ae84910cdce1b097c';
const PR_FILES = [
  'src/self-implement/gate-baseline.ts',
  'src/self-implement/gate-baseline.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-64128-PROOF.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-64128-PROOF.sim.test.ts',
  'src/ux-sim/worlds/expect/supervisors/GOAL-LAND-REPAIR-64128-PROOF.json',
  'src/ux-sim/worlds/packs/supervisors/GOAL-LAND-REPAIR-64128-PROOF.yaml',
];

function checkBaselineCleanup(root: string): string {
  const cwd = mkdtempSync(join(root, 'baseline-fixture-'));
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd, stdio: 'ignore' });
    if (result.status !== 0) throw new Error(`Fixture git ${args[0]} failed`);
  };
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.test');
  git('config', 'user.name', 'Fixture');
  writeFileSync(join(cwd, 'bun.lock'), 'fixture-lock\n');
  git('add', 'bun.lock');
  git('commit', '-qm', 'fixture');
  mkdirSync(join(cwd, 'node_modules', 'fixture'), { recursive: true });
  writeFileSync(join(cwd, 'node_modules', 'fixture', 'index.js'), 'export default 1;\n');
  const previous = process.env.ELANOUS_WORKTREE_DEPS_DIR;
  let dependencyPath = '';
  try {
    delete process.env.ELANOUS_WORKTREE_DEPS_DIR;
    const result = withBaselineWorktree(cwd, 'HEAD', dir => {
      dependencyPath = readlinkSync(join(dir, 'node_modules'));
      return existsSync(join(dependencyPath, 'fixture', 'index.js')) ? 'visited' : 'missing';
    });
    if (result !== 'visited' || !dependencyPath || existsSync(dependencyPath)) {
      throw new Error('Baseline dependency copy was not used and cleaned');
    }
    return 'clean';
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_WORKTREE_DEPS_DIR;
    else process.env.ELANOUS_WORKTREE_DEPS_DIR = previous;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64128-PROOF',
  title: 'PR #64128 proof scene verifies Bun summary attribution stops before summary and only a green same-head receipt lands once',
  async run(ctx) {
    const baselineCleanup = checkBaselineCleanup(ctx.universeRoot);
    const multiFileLog = [
      'scripts/ci-host-path-literal-gate.test.ts:',
      '(fail) scene: lint fails on a new literal > the tree as committed passes (the allowlist only ever shrinks) [1ms]',
      'src/res-graphs/spot-ship-via-hq.sim.test.ts:',
      '(fail) SPOT-SHIP-VIA-HQ → green [1ms]',
      'src/ux-sim/sim-world/browser/browser-yes-presses-for-real.sim.test.ts:',
      '(pass) browser [1ms]',
      '',
      '2 tests failed:',
      '(fail) scene: lint fails on a new literal > the tree as committed passes (the allowlist only ever shrinks)',
      '(fail) SPOT-SHIP-VIA-HQ → green',
      '',
      '2 fail',
      'Ran 3 tests across 3 files.',
    ].join('\n');

    const singularLog = [
      'src/res-graphs/spot-ship-via-hq.sim.test.ts:',
      '(fail) SPOT-SHIP-VIA-HQ → green [1ms]',
      'src/ux-sim/sim-world/browser/browser-yes-presses-for-real.sim.test.ts:',
      '(pass) browser [1ms]',
      '',
      '1 test failed:',
      '(fail) SPOT-SHIP-VIA-HQ → green',
      '',
      '1 fail',
      'Ran 2 tests across 2 files.',
    ].join('\n');

    const expectedMulti = [
      'scripts/ci-host-path-literal-gate.test.ts > scene: lint fails on a new literal > the tree as committed passes (the allowlist only ever shrinks)',
      'src/res-graphs/spot-ship-via-hq.sim.test.ts > SPOT-SHIP-VIA-HQ → green',
    ];
    const firstMulti = extractGateTestFailures(multiFileLog, () => true).map(({ name }) => name);
    const secondMulti = extractGateTestFailures(multiFileLog, () => true).map(({ name }) => name);
    if (JSON.stringify(firstMulti) !== JSON.stringify(expectedMulti) || JSON.stringify(secondMulti) !== JSON.stringify(expectedMulti)) {
      return simWorldFailure('Bun failure summary attribution leaked into the last file', JSON.stringify({ firstMulti, secondMulti }));
    }

    const singular = extractGateTestFailures(singularLog, () => true).map(({ name }) => name);
    if (JSON.stringify(singular) !== JSON.stringify(['src/res-graphs/spot-ship-via-hq.sim.test.ts > SPOT-SHIP-VIA-HQ → green'])) {
      return simWorldFailure('Singular Bun failure summary leaked into the last file', JSON.stringify(singular));
    }

    const combined = extractGateTestFailures(`${multiFileLog}\n${singularLog}`, () => true).map(({ name }) => name);
    if (JSON.stringify(combined) !== JSON.stringify([
      ...expectedMulti, 'src/res-graphs/spot-ship-via-hq.sim.test.ts > SPOT-SHIP-VIA-HQ → green',
    ])) {
      return simWorldFailure('A later Bun run disappeared after the first summary', JSON.stringify(combined));
    }

    if (extractGateTestFailures('', () => true).length !== 0) {
      return simWorldFailure('Empty gate log must produce zero failures', 'non-empty');
    }

    const pr: PrInfo = {
      number: PR, head: REPAIRED_HEAD, base: 'main', draft: false, state: 'OPEN',
      title: 'Repair PR #64128 focused gate failure', author: 'fixture', files: PR_FILES,
    };
    const green: Receipt = {
      dir: ctx.universeRoot, rawDir: ctx.universeRoot, head: REPAIRED_HEAD, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-64128-PROOF.sim.test.ts'],
      focusedExit: 0,
    };
    const attempts: string[] = [];

    async function tick(name: string, receipt: Receipt | null) {
      const stateRoot = join(ctx.universeRoot, name);
      mkdirSync(stateRoot, { recursive: true });
      const deps: LandDeps = {
        stateRoot, now: () => new Date('2026-12-30T11:55:00Z'), mode: 'live', synthetic: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => number === PR && receipt?.head === wanted ? receipt : null,
        olderReceiptHead: () => null,
        focused: row => row.focusedExit === 0 ? { pass: 2, fail: 0 } : { pass: 0, fail: 1 },
        security: () => [],
        land: async () => { attempts.push(name); return { rc: 0, text: 'merged' }; },
        post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      return {
        error: result.error,
        decision: result.decisions.find(row => row.pr === PR),
        landed: readLedger(stateRoot).find(row => row.pr === PR && row.event === 'landed'),
      };
    }

    const missing = await tick('missing', null);
    const stale = await tick('stale', { ...green, head: OLD_HEAD });
    const conflict = await tick('conflict', { ...green, red: { failed: [{ name: 'merge-main', exit: 1 }] } });
    const red = await tick('red', { ...green, red: { failed: [{ name: 'rules-and-ratchets', exit: 1 }] } });
    const unchecked = await tick('unchecked', { ...green, contractScenes: 'absent' });
    const accepted = await tick('green', green);
    const repeated = await tick('green', green);
    const observed = { baselineCleanup, firstMulti, singular, missing, stale, conflict, red, unchecked, accepted, repeated, attempts };
    ctx.recorder.event('land.repair.64128.proof', observed);

    if (missing.error || missing.decision?.cls !== 'no-receipt'
      || stale.error || stale.decision?.cls !== 'no-receipt'
      || conflict.error || conflict.decision?.cls !== 'merge-conflict'
      || red.error || red.decision?.cls !== 'pregate-red'
      || unchecked.error || unchecked.decision?.cls !== 'contract-scene-absent'
      || accepted.error || accepted.decision?.action !== 'land' || accepted.landed?.head !== REPAIRED_HEAD
      || repeated.error || repeated.decision !== undefined || attempts.join(',') !== 'green') {
      return simWorldFailure('landing admission differs from the PR #64128 repair contract', JSON.stringify(observed));
    }
    return { ok: true };
  },
}];

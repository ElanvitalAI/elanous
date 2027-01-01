// GOAL-MAIN-TYPES-144EBD3875AC-PROOF — prove the shipped review-pick module has one canonical casing and still runs.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldScenarios as shipped } from './TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SUPERVISORS = join(REPO_ROOT, 'src/ux-sim/sim-world/supervisors');
const PACKS = join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors');
const EXPECTS = join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors');
const STEM = 'TEST-BACK-SHIPPED-PLAN-REVIEW-PICK';
const MODULE = `${STEM}.ts`;
const TEST = `${STEM}.sim.test.ts`;
const PACK = `${STEM}.yaml`;
const EXPECT = `${STEM}.json`;
const LOWER_MODULE = `test-back-shipped-plan-review-pick.ts`;
const LOWER_TEST = `test-back-shipped-plan-review-pick.sim.test.ts`;

type ReadResult = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string };

type GitResult = { readonly ok: true; readonly lines: readonly string[] } | { readonly ok: false; readonly reason: string };

function readText(path: string): ReadResult {
  try {
    return { ok: true, text: readFileSync(path, 'utf8') };
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unknown read failure';
    return { ok: false, reason: `could not read ${path}: ${detail}` };
  }
}

function tracked(root: string, path: string): GitResult {
  const result = spawnSync('git', ['ls-files', '--', path], { maxBuffer: 256 * 1024 * 1024, cwd: root, encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? (result.stderr.trim() || 'unknown git read failure');
    return { ok: false, reason: `could not read git index for ${path}: ${detail}` };
  }
  return { ok: true, lines: result.stdout.split('\n').filter((line) => line.length > 0) };
}

function isCanonical(entries: readonly string[], expected: string): boolean {
  const sameCaseInsensitive = entries.filter((entry) => entry.toLowerCase() === expected.toLowerCase());
  return sameCaseInsensitive.length === 1 && sameCaseInsensitive[0] === expected;
}

function casingConflictIsRejected(entries: readonly string[], expected: string): boolean {
  return !isCanonical(entries, expected);
}

function failure(reason: string, detail: string): SimWorldScenarioOutcome {
  return simWorldFailure(`${reason}: ${detail}`, reason);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-144EBD3875AC-PROOF',
    title: 'The shipped review-pick path has no case-conflicting module and remains green',
    async run(ctx) {
      let moduleNames: readonly string[];
      let packNames: readonly string[];
      let expectNames: readonly string[];
      try {
        moduleNames = readdirSync(SUPERVISORS);
        packNames = readdirSync(PACKS);
        expectNames = readdirSync(EXPECTS);
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'unknown directory read failure';
        return failure('could-not-read-scene-input', detail);
      }

      // C1: the source, test, pack, and expect each have exactly one canonical case-sensitive entry.
      if (!isCanonical(moduleNames, MODULE)) return failure('module-casing-conflict', JSON.stringify(moduleNames));
      if (!isCanonical(moduleNames, TEST)) return failure('test-casing-conflict', JSON.stringify(moduleNames));
      if (!isCanonical(packNames, PACK)) return failure('pack-casing-conflict', JSON.stringify(packNames));
      if (!isCanonical(expectNames, EXPECT)) return failure('expect-casing-conflict', JSON.stringify(expectNames));

      const testSource = readText(join(SUPERVISORS, TEST));
      if (!testSource.ok) return failure('could-not-read-scene-input', testSource.reason);
      const packSource = readText(join(PACKS, PACK));
      if (!packSource.ok) return failure('could-not-read-scene-input', packSource.reason);
      const expectSource = readText(join(EXPECTS, EXPECT));
      if (!expectSource.ok) return failure('could-not-read-scene-input', expectSource.reason);

      // C1/U1: every source reference uses the same canonical spelling.
      const importSpec = `./${STEM}.js`;
      if (!testSource.text.includes(`from '${importSpec}'`) && !testSource.text.includes(`from \"${importSpec}\"`)) {
        return failure('test-import-casing-conflict', `expected ${importSpec}`);
      }
      const packModule = `module: src/ux-sim/sim-world/supervisors/${MODULE}`;
      if (!packSource.text.includes(packModule)) return failure('pack-module-casing-conflict', packModule);
      if (!expectSource.text.includes(`supervisors/${STEM}`)) return failure('expect-row-missing', STEM);

      const trackedLowerModule = tracked(REPO_ROOT, `src/ux-sim/sim-world/supervisors/${LOWER_MODULE}`);
      if (!trackedLowerModule.ok) return failure('could-not-read-scene-input', trackedLowerModule.reason);
      const trackedLowerTest = tracked(REPO_ROOT, `src/ux-sim/sim-world/supervisors/${LOWER_TEST}`);
      if (!trackedLowerTest.ok) return failure('could-not-read-scene-input', trackedLowerTest.reason);
      if (trackedLowerModule.lines.length !== 0 || trackedLowerTest.lines.length !== 0) {
        return failure('lowercase-alias-tracked', JSON.stringify({ module: trackedLowerModule.lines, test: trackedLowerTest.lines }));
      }

      // E1/W2: removing the casing repair (adding either lowercase alias) must be rejected, not pass.
      if (!casingConflictIsRejected([...moduleNames, LOWER_MODULE], MODULE)) {
        return failure('repair-removal-not-detected', LOWER_MODULE);
      }
      if (!casingConflictIsRejected([...moduleNames, LOWER_TEST], TEST)) {
        return failure('repair-removal-not-detected', LOWER_TEST);
      }

      // W1/U1: enter through the shipped scenario and exercise its real path in the isolated universe.
      const target = shipped[0];
      if (!target) return failure('shipped-scenario-missing', STEM);
      const result = await target.run(ctx);
      if (!result.ok) return result;

      ctx.recorder.event('main-types.casing-proof', {
        module: MODULE,
        test: TEST,
        pack: PACK,
        expect: EXPECT,
        aliases: 'absent',
        repairRemoval: 'red',
      });
      return { ok: true };
    },
  },
];

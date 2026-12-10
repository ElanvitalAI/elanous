// CLASSIC-DEL-MOUSE-STATUS-LINE-2 — Only the two dedicated classic mouse-status-line test files are removed.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const REMOVED_TESTS = [
  'test/dashboard-mouse-status-line-layout.test.ts',
  'test/dashboard-mouse-status-line.test.ts',
] as const;
const KEPT_FILES = [
  'test/status-bar-live-cases.sim.test.ts',
  'src/dashboard/input/mouse-status-line.ts',
  'src/dashboard/input/mouse-wiring.ts',
] as const;
const SCAN_DIRS = ['src', 'apps', 'scripts', 'test', 'graphs'] as const;
const REF_PATTERN = /dashboard-mouse-status-line-layout|dashboard-mouse-status-line\.test/u;

function findTextRefs(root: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string, relBase: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (rel !== 'src/ux-sim/sim-world/classic-tui-retire/classic-only-tests-removed.ts'
        && /\.(?:[cm]?[jt]sx?|ya?ml|json)$/u.test(entry.name)) {
        if (REF_PATTERN.test(readFileSync(full, 'utf8'))) hits.push(rel);
      }
    }
  };
  for (const top of SCAN_DIRS) {
    const dir = join(root, top);
    if (existsSync(dir)) walk(dir, top);
  }
  return hits.sort();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLASSIC-ONLY-TESTS-REMOVED',
    title: 'Only the two dedicated classic mouse-status-line test files are removed',
    async run(ctx) {
      const removedRemaining = REMOVED_TESTS.filter((p) => existsSync(join(ROOT, p)));
      const keptMissing = KEPT_FILES.filter((p) => !existsSync(join(ROOT, p)));
      const codeRefs = findTextRefs(ROOT);

      const actual = {
        removedRemaining,
        keptMissing,
        codeRefs,
      };
      const expected = {
        removedRemaining: [],
        keptMissing: [],
        codeRefs: [],
      };

      ctx.recorder.event('classic-tui-retire.only-tests-removed', {
        seed: ctx.seed,
        ...actual,
        keptCount: KEPT_FILES.length,
      });
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: REMOVED_TESTS.length + KEPT_FILES.length,
        completed: REMOVED_TESTS.length + KEPT_FILES.length,
        hints: 0,
        tasks: REMOVED_TESTS.length + KEPT_FILES.length,
        timeMs: 20,
      });

      if (!isDeepStrictEqual(actual, expected)) {
        return {
          ok: false,
          diff: JSON.stringify({ expected, actual }),
          reason: 'classic-only test removal contract mismatch',
        };
      }
      return { ok: true, reason: 'only the two dedicated classic mouse-status-line test files were removed with zero code refs' };
    },
  },
];

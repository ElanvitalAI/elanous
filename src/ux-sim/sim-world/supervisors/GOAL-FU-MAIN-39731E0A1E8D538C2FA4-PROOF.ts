// Reproduce the mac-smoke warning-only path failure without the repair, then verify the repaired test passes.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const testFile = 'scripts/release-loop/release-loop-graph-gate.test.ts';
const id = 'GOAL-FU-MAIN-39731E0A1E8D538C2FA4-PROOF';
const named = 'mac-smoke fail and error are warning-only: the graph continues to pwa and publishing';
const repairedSegment = "'desktop-feed-release', 'release-outside-update-check', 'traffic-verify-complete'";
const unrepairedSegment = "'desktop-feed-release', 'traffic-verify-complete'";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'mac-smoke warning-only graph test fails without release-outside-update-check and passes with the repair',
  async run(ctx) {
    const scratch = join(ctx.universeRoot, 'release-loop-mac-smoke-proof');
    try {
      mkdirSync(join(scratch, 'scripts', 'release-loop'), { recursive: true });
      for (const entry of readdirSync(root)) {
        if (entry !== 'scripts') symlinkSync(join(root, entry), join(scratch, entry));
      }
      for (const entry of readdirSync(join(root, 'scripts'))) {
        if (entry !== 'release-loop') symlinkSync(join(root, 'scripts', entry), join(scratch, 'scripts', entry));
      }
      for (const entry of readdirSync(join(root, 'scripts', 'release-loop'))) {
        if (entry === 'release-loop-graph-gate.test.ts' || entry === 'release-loop-graph.test-harness.ts') continue;
        symlinkSync(join(root, 'scripts', 'release-loop', entry), join(scratch, 'scripts', 'release-loop', entry));
      }
      writeFileSync(
        join(scratch, 'scripts', 'release-loop', 'release-loop-graph.test-harness.ts'),
        readFileSync(join(root, 'scripts', 'release-loop', 'release-loop-graph.test-harness.ts'), 'utf8'),
      );

      const source = readFileSync(join(root, testFile), 'utf8');
      if (source.split(repairedSegment).length !== 2) {
        return { ok: false, reason: 'Repair anchor missing or ambiguous', diff: repairedSegment };
      }
      writeFileSync(join(scratch, testFile), source.replace(repairedSegment, unrepairedSegment));

      const run = (cwd: string) => spawnSync(process.execPath, ['test', testFile, '-t', named], {
        cwd, encoding: 'utf8', timeout: 120000,
      });

      const before = run(scratch);
      const red = (before.stdout ?? '') + (before.stderr ?? '');
      if (before.status !== 1 || !red.includes('(fail) ' + named) || !red.includes('release-outside-update-check')) {
        return { ok: false, reason: 'E1: unrepaired test did not reproduce the recorded main failure', diff: red || String(before.error) };
      }

      const after = run(root);
      const green = (after.stdout ?? '') + (after.stderr ?? '');
      if (after.status !== 0 || !/\b1 pass\b/.test(green) || !/\b0 fail\b/.test(green) || green.includes('(fail)')) {
        return { ok: false, reason: 'U1: repaired focused test did not pass', diff: green || String(after.error) };
      }

      ctx.recorder.event('release-loop.mac-smoke.proof', { testFile, named, beforeExit: before.status, afterExit: after.status });
      return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];

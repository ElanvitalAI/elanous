// Run the original WATCH and core-finding checks unchanged, then exercise the real coverage test against a new detectable stop.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as watch } from './WATCH-CLOSES-WHAT-HAS-PASSED.js';
import { simWorldScenarios as findings } from './core-findings-watch-closes-without-the-queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CORE-FINDINGS-WATCH-CLOSES-WITHOUT-THE-QUEUE',
  title: 'WATCH keeps its queue-independent closure and detects an unruled stop',
  async run(ctx) {
    for (const [name, scene] of [['watch', watch[0]!], ['findings', findings[0]!]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scene.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }

    // A sibling copy preserves relative imports while leaving the checkout's product untouched.
    // The added hit is unreachable at runtime but is a detectable name in the actual source.
    const kit = join(import.meta.dir, '../../../kit');
    const copy = mkdtempSync(join(kit, '.watch-coverage-scene-'));
    try {
      cpSync(join(kit, 'director-catch'), copy, { recursive: true });
      const live = join(copy, 'live.ts');
      writeFileSync(live, readFileSync(live, 'utf8') + "\nif (false) { hit('Scene unruled stop', 'dispatch', 'e'); }\n");
      const test = spawnSync(process.execPath, ['test', join(copy, 'surgery.test.ts'), '--test-name-pattern', 'every stop WATCH can name has a rule for when it is over'], { encoding: 'utf8', timeout: 30_000 });
      const output = (test.stdout ?? '') + (test.stderr ?? '');
      const got = { exit: test.status, timedOut: Boolean(test.error || test.signal), failedCoverage: output.includes('(fail) every stop WATCH can name has a rule for when it is over'), namedStop: output.includes('Scene unruled stop') };
      const want = { exitNonzero: true, failedCoverage: true, namedStop: true };
      ctx.recorder.event('new-unruled-stop-fails-coverage-test', got);
      if (got.timedOut || test.status === null || test.status === 0 || !got.failedCoverage || !got.namedStop) {
        return simWorldFailure('Expected the shipped coverage test to fail and name the new unruled stop', JSON.stringify({ want, got, output: output.slice(-3000) }));
      }
      return { ok: true };
    } finally { rmSync(copy, { recursive: true, force: true }); }
  },
}];

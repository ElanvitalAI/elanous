import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../scenario.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/kit/resource-facts/route-purposes.test.ts';
const before = 'a7cee9b3b6e36e478b3210d61a4a6f6ad183b191';

// This measures the identified stale-test regression, not the unnamed historical ratchet refusal.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-DDBB3752DF99-PROOF',
  title: 'Resource facts load-order test rejects the stale help export',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'facts-load-proof-'));
    try {
      const clone = spawnSync('git', ['clone', '--quiet', '--shared', '--no-hardlinks', root, dir], { encoding: 'utf8' });
      if (clone.status !== 0) return { ok: false, diff: `Clone failed: ${clone.stderr || clone.error?.message}` };
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const run = () => spawnSync('bun', ['test', file], { cwd: dir, encoding: 'utf8' });
      const green = run();
      const old = spawnSync('git', ['show', `${before}:${file}`], { cwd: root, encoding: 'utf8' });
      if (old.status !== 0 || !old.stdout.includes('g.FACT_KEYS_HELP.includes')) return { ok: false, diff: `Historical test unavailable: ${old.stderr}` };
      writeFileSync(join(dir, file), old.stdout);
      const red = run();
      const greenOutput = green.stdout + green.stderr;
      const redOutput = red.stdout + red.stderr;
      ctx.recorder.event('facts-load.proof', { greenStatus: green.status, redStatus: red.status });
      if (green.status !== 0 || !/\b6 pass\b/.test(greenOutput) || !/\b0 fail\b/.test(greenOutput)) return { ok: false, diff: `Repaired test did not pass: ${greenOutput}` };
      for (const first of ['route.ts', 'get.ts', 'index.ts', 'facts.ts', 'cli.ts']) {
        if (!redOutput.includes(`(fail) resource facts load when ${first} comes first`)) return { ok: false, diff: `Missing expected failure: ${redOutput}` };
      }
      if (red.status !== 1 || !/\b1 pass\b/.test(redOutput) || !/\b5 fail\b/.test(redOutput)) return { ok: false, diff: `Historical test did not fail as expected: ${redOutput}` };
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];

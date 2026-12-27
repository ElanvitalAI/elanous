// The proof enters through the actual focused tests; their graph assertions check both source and Weave.
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-TESTS-BRIEF-CONTEXT-PROOF',
  title: 'brief-items and nightly-condense tests pass on Weave and old graphs',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const proc = Bun.spawn(['bun', 'test', 'src/briefing/brief-items.test.ts', 'src/context-bus/nightly-condense.test.ts'],
      { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    const output = stdout + stderr;
    ctx.recorder.event('focused-tests', { exitCode: code });
    if (code !== 0 || !output.includes('0 fail') || !output.includes('installed nightly YAML wires each node') ||
        !output.includes('DEMO1104-ABSORB-BRIEFING: intake-daily')) {
      return { ok: false, reason: 'focused tests did not pass', diff: output.slice(-4000) };
    }
    return { ok: true };
  },
}];

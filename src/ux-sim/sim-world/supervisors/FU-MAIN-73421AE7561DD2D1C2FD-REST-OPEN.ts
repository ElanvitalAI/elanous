import { resolve } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

async function run(): Promise<SimWorldScenarioOutcome> {
  const file = resolve(import.meta.dir, '../../../land-graph/conflict-route-prelanding.test.ts');
  // Run the shipped flow-node path through the existing cross-process regression and its neighboring cases.
  for (const args of [[file, '-t', '^two processes produce one repair goal$'], [file]]) {
    const process = Bun.spawn([Bun.which('bun') ?? 'bun', 'test', ...args], { stdout: 'pipe', stderr: 'pipe' });
    const [code, stdout, stderr] = await Promise.all([process.exited, new Response(process.stdout).text(), new Response(process.stderr).text()]);
    const output = stdout + stderr;
    if (code !== 0 || !/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, reason: 'conflict-route-regression-failed', diff: `exit=${code}\n${output}` };
    }
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-73421AE7561DD2D1C2FD-REST-OPEN',
  title: 'Concurrent conflict scans keep one repair goal and preserve existing paths',
  run,
}];

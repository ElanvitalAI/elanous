import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const entry = 'workdir-contract.sim.test.ts';
const worker = resolve(import.meta.dir, '../../../worker');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-WORKDIR-CONTRACT-SIM-TES-C0E4BC',
  title: 'Workdir contract keeps fleet and Elan behavior after the test split',
  async run({ universeRoot, recorder }) {
    // The complete expected local graph is a DAG. Check both suites and their shared leaf.
    const scan = new Bun.Transpiler({ loader: 'ts' });
    const sources = [entry, 'workdir-contract.sim.elan.ts', 'workdir-contract.sim.fixtures.ts']
      .map(file => readFileSync(join(worker, file), 'utf8'));
    const lines = sources.map(source => source.split('\n').length - 1);
    const edges = sources.map(source => scan.scanImports(source)
      .map(row => row.path).filter(path => path.includes('workdir-contract.sim.')).sort());
    recorder.event('workdir.split', { lines, edges });
    const expected = [
      ['./workdir-contract.sim.elan.js', './workdir-contract.sim.fixtures.js'],
      ['./workdir-contract.sim.fixtures.js'], [],
    ];
    if (lines[0]! >= 421 || JSON.stringify(edges) !== JSON.stringify(expected)) {
      return { ok: false, diff: 'Expected a smaller entry and harness and Elan cases sharing fixtures' };
    }

    // Run the original entry so the real fleet driver, Git worktrees and fake organs exercise registration too.
    const result = Bun.spawnSync([process.execPath, 'test', join(worker, entry)], {
      cwd: resolve(worker, '../..'),
      env: { ...process.env, TMPDIR: universeRoot, NO_COLOR: '1' },
    });
    const output = result.stdout.toString() + result.stderr.toString();
    const cases = [...output.matchAll(/\(pass\) (W\d+[a-z]?) /g)].map(match => match[1]);
    recorder.event('workdir.cases', { cases, exit: result.exitCode });
    if (result.exitCode !== 0 || cases.join(',') !== 'W1,W2,W3,W4,W5,W6,W6b,W7,W7c,W8,W9') {
      return { ok: false, diff: `Expected all eleven workdir cases to pass: ${output.slice(-1500)}` };
    }
    return { ok: true };
  },
}];

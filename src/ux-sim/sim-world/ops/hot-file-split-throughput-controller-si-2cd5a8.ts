import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const suites = [
  'throughput-controller-sim.test.ts',
  'throughput-controller-verdict.test.ts',
  'throughput-controller-board-scope.test.ts',
];
const fixture = '../../test/fixtures/throughput-controller-sim-fixtures.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-THROUGHPUT-CONTROLLER-SI-2CD5A8',
  title: 'Throughput simulations retain verdict and board scope coverage after splitting',
  async run({ universeRoot, recorder }) {
    const cwd = join(import.meta.dir, '../../../..');
    const read = (name: string) => readFileSync(join(cwd, 'src/loops', name), 'utf8');
    const lines = suites.map(name => read(name).split('\n').length - 1);
    const scan = new Bun.Transpiler({ loader: 'ts' });
    // All three suites depend on the same runtime leaf and never on each other.
    const leaf = scan.scanImports(read(fixture.replace(/js$/, 'ts'))).length === 0;
    const independent = suites.every(name => {
      const imports = scan.scanImports(read(name)).map(row => row.path);
      return imports.includes(fixture) && !imports.some(path => /\.test(?:\.|$)/.test(path));
    });
    recorder.event('throughput.split', { lines, leaf, independent });
    if (lines[0]! >= 1062 || !leaf || !independent) {
      return { ok: false, diff: 'Expected a smaller suite and three independent consumers of the fixture' };
    }

    // Run the original synthetic events, including missing and corrupt ledger cases.
    const result = Bun.spawnSync([process.execPath, 'test', ...suites.map(name => 'src/loops/' + name)], {
      cwd, env: { ...process.env, TMPDIR: universeRoot, ELANOUS_CONFIG_DIR: universeRoot, NO_COLOR: '1' },
    });
    const output = result.stderr.toString() + result.stdout.toString();
    const passed = Number(output.match(/(\d+) pass\b/)?.[1]);
    const assertions = Number(output.match(/(\d+) expect\(\) calls/)?.[1]);
    recorder.event('throughput.tests', { passed, assertions, exit: result.exitCode });
    return result.exitCode === 0 && passed >= 35 && assertions >= 233
      ? { ok: true }
      : { ok: false, diff: output.slice(-1200) };
  },
}];

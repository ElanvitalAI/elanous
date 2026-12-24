// Duplicate between-test errors must remain separately attributed in the real gate comparison.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareFailures } from '../../../kit/gate-desk/failure-compare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-SUITE-9D3DA4307975-PROOF',
  title: 'Suite errors retain their separate attribution',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'suite-errors');
    mkdirSync(join(root, 'test'), { recursive: true });
    writeFileSync(join(root, 'test/a.test.ts'), "import { test } from 'bun:test'; Promise.reject(Error('same')); Promise.reject(Error('same')); test('fine', () => {});\n");
    const junit = join(root, 'junit.xml');
    const result = spawnSync(process.execPath, ['test', '--reporter=junit', `--reporter-outfile=${junit}`, './test/a.test.ts'], { cwd: root, encoding: 'utf8' });
    if (result.status !== 1) return simWorldFailure('fixture did not fail', `exit: ${result.status}`);
    const actual = compareFailures({ log: result.stdout + result.stderr, junit: readFileSync(junit, 'utf8'), files: ['test/a.test.ts'] }).all;
    const expected = ['test/a.test.ts > unhandled error between tests: error: same', 'test/a.test.ts > unhandled error between tests: error: same (2)'];
    ctx.recorder.event('suite-errors', { actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('duplicate errors lost attribution', JSON.stringify(actual));
    return { ok: true };
  },
}];

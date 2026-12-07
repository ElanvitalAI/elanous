import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../..');
const base = 'seat-inbox-plan-ack';
const modulePath = `src/dashboard/input/${base}.ts`;
const testPath = `src/dashboard/input/${base}.test.ts`;
const scenePath = `src/dashboard/input/${base}.retirement.sim.test.ts`;

function run() {
  const paths = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z', '--', 'src', 'scripts', 'test', 'bin', 'apps'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const productionReferences = [...new Set(paths)].filter((path) => {
    if (path === modulePath || path === testPath || path === scenePath || /(?:^|\/)[^/]+\.(?:test|spec)\.[^/]+$/.test(path) || /\.(?:md|txt)$/.test(path)) return false;
    if (!existsSync(resolve(root, path))) return false;
    return readFileSync(resolve(root, path), 'utf8').includes(base);
  });
  return { productionReferences, moduleExists: existsSync(resolve(root, modulePath)), testExists: existsSync(resolve(root, testPath)) };
}

test('CLASSIC-DEL-LEAF-1-1: retirement requires zero production references and preserves live test cases', () => {
  const actual = run();
  expect(actual.productionReferences).toEqual([]);
  expect(actual.moduleExists).toBe(false);
  // All four original cases exercise exports of the retired module; none is standalone live coverage.
  expect(actual.testExists).toBe(false);
});

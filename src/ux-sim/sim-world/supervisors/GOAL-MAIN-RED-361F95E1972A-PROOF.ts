import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const TEST_FILE = 'src/kit/resource-facts/route-purposes.test.ts';
const GET_FILE = 'src/kit/resource-facts/get.ts';
const ROUTE_FILE = 'src/kit/resource-facts/route.ts';
const SAFE_IMPORT = "import { eligibility, hostsByTag, hostsFor, isRoutePurpose, workerHosts } from './route.js';\nimport { ROUTE_PURPOSES } from './route-purposes.js';";
const BROKEN_IMPORT = "import { eligibility, hostsByTag, hostsFor, isRoutePurpose, ROUTE_PURPOSES, workerHosts } from './route.js';";
const SAFE_ROUTE_IMPORT = "import { ROUTE_PURPOSES } from './route-purposes.js';";
const BROKEN_ROUTE_IMPORT = "export const ROUTE_PURPOSES = ['pregate', 'cheap-check', 'full-gate', 'tsc', 'test-run', 'ta-launch', 'hand-placement', 'review', 'burst'] as const;";
const SAFE_ROUTE_EXPORT = 'export { ROUTE_PURPOSES } from \'./route-purposes.js\';';
const BROKEN_ROUTE_EXPORT = '';

export function checkedRatchetOutput(result: ReturnType<typeof spawnSync>, expectedStatus: number): string {
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  if (result.error) throw result.error;
  assert.equal(result.signal, null, `ratchet terminated by signal ${result.signal}\n${output}`);
  assert.equal(result.status, expectedStatus, `ratchet exited with an unexpected status\n${output}`);
  return output;
}

function runRatchet(cwd: string, expectedStatus: number): string {
  const result = spawnSync(process.execPath, ['test', TEST_FILE], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return checkedRatchetOutput(result, expectedStatus);
}

function resultLine(output: string, pass: number, fail: number): void {
  assert.match(output, new RegExp(`\\b${pass} pass\\b`), output);
  assert.match(output, new RegExp(`\\b${fail} fail\\b`), output);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-361F95E1972A-PROOF',
  title: 'The resource-facts initialization ratchet is green and returns red when its repair is removed',
  async run(ctx) {
    const mainApi = await mainApiScenarios[0]!.run({ ...ctx, recorder: { ...ctx.recorder, event: () => {} } });
    if (!mainApi.ok) return mainApi;
    const current = runRatchet(ROOT, 0);
    resultLine(current, 6, 0);
    assert.doesNotMatch(current, /before initialization/);

    const scratch = mkdtempSync(join(ctx.universeRoot, 'main-red-repair-cut-'));
    try {
      const checkout = join(scratch, 'checkout');
      execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', ROOT, checkout], { cwd: ROOT, timeout: 120_000 });
      execFileSync('git', ['checkout', '--quiet', '--detach', 'HEAD'], { cwd: checkout, timeout: 120_000 });
      symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(checkout, 'node_modules'));
      const get = join(checkout, GET_FILE);
      const route = join(checkout, ROUTE_FILE);
      const source = readFileSync(get, 'utf8');
      const routeSource = readFileSync(route, 'utf8');
      assert.equal(source.includes(SAFE_IMPORT), true, 'the checkout must contain the repaired get import boundary');
      assert.equal(routeSource.includes(SAFE_ROUTE_IMPORT), true, 'the checkout must contain the repaired route import boundary');
      assert.equal(routeSource.includes(SAFE_ROUTE_EXPORT), true, 'the checkout must re-export the shared route purposes');
      const lazyHelp = 'export const factKeysHelp = () => `';
      assert.equal(source.split(lazyHelp).length, 2, 'the checkout must contain the lazy help boundary');
      writeFileSync(get, source.replace(SAFE_IMPORT, BROKEN_IMPORT).replace(lazyHelp, 'const FACT_KEYS_HELP = `').replace('\n\n/** Shell form:', '\nexport const factKeysHelp = () => FACT_KEYS_HELP;\n\n/** Shell form:'));
      writeFileSync(route, routeSource.replace(SAFE_ROUTE_IMPORT, BROKEN_ROUTE_IMPORT).replace(SAFE_ROUTE_EXPORT, BROKEN_ROUTE_EXPORT));

      const broken = runRatchet(checkout, 1);
      resultLine(broken, 3, 3);
      assert.match(broken, /\(fail\) resource facts load when route\.ts comes first/);
      assert.match(broken, /ReferenceError: Cannot access 'ROUTE_PURPOSES' before initialization/);
      ctx.recorder.event('main-red-repair-proof', {
        current: '6 pass / 0 fail',
        removedRepair: '3 pass / 3 fail',
        failure: "ReferenceError: Cannot access 'ROUTE_PURPOSES' before initialization",
      });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];

const TEST = 'src/kit/resource-facts/route-purposes.test.ts';
const REPAIRED = "g.factKeysHelp().includes('pregate')";
const OLD = "g.FACT_KEYS_HELP.includes('pregate')";

function run(cwd: string) {
  const result = spawnSync(process.execPath, ['test', TEST], { cwd, encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.signal, null, 'test was interrupted');
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

export const mainApiScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-361F95E1972A-PROOF',
  title: 'Resource facts load-order ratchet passes and detects its removed repair',
  async run(ctx) {
    const scratch = mkdtempSync(join(ctx.universeRoot, 'main-red-proof-'));
    try {
      const current = run(ROOT);
      assert.equal(current.status, 0, current.output);
      assert.match(current.output, /\b6 pass\b/);
      assert.match(current.output, /\b0 fail\b/);
      const checkout = join(scratch, 'checkout');
      execFileSync('git', ['clone', '--quiet', '--shared', '--no-checkout', ROOT, checkout], { timeout: 120_000 });
      execFileSync('git', ['checkout', '--quiet', '--detach', 'HEAD'], { cwd: checkout, timeout: 120_000 });
      symlinkSync(realpathSync(join(ROOT, 'node_modules')), join(checkout, 'node_modules'));
      const path = join(checkout, TEST);
      const source = readFileSync(path, 'utf8');
      assert.equal(source.split(REPAIRED).length, 2, 'expected exactly one repaired expression');
      writeFileSync(path, source.replace(REPAIRED, OLD));
      const broken = run(checkout);
      assert.equal(broken.status, 1, broken.output);
      assert.match(broken.output, /\b1 pass\b/);
      assert.match(broken.output, /\b5 fail\b/);
      for (const first of ['route.ts', 'get.ts', 'index.ts', 'facts.ts', 'cli.ts']) {
        assert.ok(broken.output.includes(`(fail) resource facts load when ${first} comes first`), broken.output);
      }
      assert.match(broken.output, /FACT_KEYS_HELP/);
      ctx.recorder.event('main-red-repair-proof', { current: '6 pass / 0 fail', removedRepair: '1 pass / 5 fail' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];

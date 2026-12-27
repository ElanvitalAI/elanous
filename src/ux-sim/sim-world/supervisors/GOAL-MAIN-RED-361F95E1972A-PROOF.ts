import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const TEST = 'src/kit/resource-facts/route-purposes.test.ts';
const REPAIRED = "g.factKeysHelp().includes('pregate')";
const OLD = "g.FACT_KEYS_HELP.includes('pregate')";

function run(cwd: string) {
  const result = spawnSync(process.execPath, ['test', TEST], { cwd, encoding: 'utf8', timeout: 120_000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.signal, null, 'test was interrupted');
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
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

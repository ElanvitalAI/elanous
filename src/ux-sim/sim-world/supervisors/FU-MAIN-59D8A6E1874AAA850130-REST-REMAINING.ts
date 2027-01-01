import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../scenario.js';

const root = resolve(import.meta.dir, '../../../..');

// Run the test runner, not the CLI: its own tests isolate the real Node launcher.
function runTestFile(file: string) {
  const result = spawnSync(process.execPath, ['test', file], {
    cwd: root, encoding: 'utf8', timeout: 120_000,
  });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  assert.equal(result.status, 0, output);
  assert.match(output, /\b6 pass\b/);
  assert.match(output, /\b0 fail\b/);
  assert.doesNotMatch(output, /\b\d+ skip(?:ped)?\b/i);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-59D8A6E1874AAA850130-REST-REMAINING',
  title: 'Node package entry test runs and both named commands reach the launcher',
  async run(ctx) {
    try {
      // A zero-test success is not evidence; the suite also sends --version through Node.
      runTestFile('test/bin-node-shim.test.ts');
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { bin: Record<string, string> };
      assert.equal(pkg.bin.elanous, './bin/elanous.cjs');
      assert.equal(pkg.bin.eln, './bin/elanous.cjs');
      ctx.recorder.event('node.entry.proof', { tests: 6, commands: ['elanous', 'eln'] });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];

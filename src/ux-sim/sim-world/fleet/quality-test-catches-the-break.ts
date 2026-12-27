// Exercise the shipped checker against actual commands and disposable mutations.
import assert from 'node:assert/strict';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testCatchesBreak } from '../../../kit/quality/test-catches-break.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUALITY-TEST-CATCHES-THE-BREAK',
  title: 'A test catches a changed-line break and an empty test survives',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'quality-break-'));
    try {
      const source = "exports.canShip = (approved) => approved === true;\n";
      writeFileSync(join(root, 'source.cjs'), source);
      writeFileSync(join(root, 'check.cjs'), "const assert = require('node:assert/strict');\nconst { canShip } = require('./source.cjs');\nassert.equal(canShip(true), true);\nassert.equal(canShip(false), false);\n");
      writeFileSync(join(root, 'empty.cjs'), "require('./source.cjs').canShip(true);\n");
      writeFileSync(join(root, 'red.cjs'), "require('node:assert/strict').equal(1, 2);\n");
      // Exercise the registered work review command, not just its underlying checker.
      writeFileSync(join(root, 'real.test.js'), "const { test, expect } = require('bun:test'); const { canShip } = require('./source.cjs'); test('ship', () => { expect(canShip(true)).toBe(true); expect(canShip(false)).toBe(false); });\n");
      writeFileSync(join(root, 'empty.test.js'), "const { test } = require('bun:test'); const { canShip } = require('./source.cjs'); test('empty', () => { canShip(true); });\n");
      const command = spawnElanousSync(['--test', 'work', 'review', 'test-break', '--cwd', root, '--changed', 'source.cjs:1', '--test-file', 'real.test.js', '--test-file', 'empty.test.js'], { stateDir: join(root, 'state'), env: { ...process.env, ELANOUS_CAPSULE_PROD_DISPATCH: undefined }, encoding: 'utf8', timeout: 120_000 });
      assert.equal(command.status, 1, `expected command to identify an empty test (exit 1), observed ${command.status}: ${command.stdout} ${command.stderr}`);
      const report = JSON.parse(String(command.stdout ?? '').trim().split('\n').find(line => line.startsWith('{')) ?? '{}');
      assert.deepEqual([report.status, report.effectiveBreaks, report.emptyTests], ['ok', 1, ['empty.test.js']], `expected caught break and empty test, observed ${JSON.stringify(report)}`);
      assert.equal(readFileSync(join(root, 'source.cjs'), 'utf8'), source, 'command must leave original intact');

      const check = { name: 'check', argv: [process.execPath, 'check.cjs'] };
      const empty = { name: 'empty', argv: [process.execPath, 'empty.cjs'] };
      const result = testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }], [check, empty]);
      ctx.recorder.event('quality-test-catches-break', result);
      assert.equal(result.status, 'ok', JSON.stringify(result));
      assert.equal(result.effectiveBreaks, 1, JSON.stringify(result));
      assert.deepEqual(result.emptyTests, ['empty']);
      assert.equal(readFileSync(join(root, 'source.cjs'), 'utf8'), source, 'mutation must not touch the original');

      const red = testCatchesBreak(root, [{ path: 'source.cjs', line: 1 }], [
        { name: 'red', argv: [process.execPath, 'red.cjs'] },
      ]);
      ctx.recorder.event('quality-baseline-red', red);
      assert.equal(red.status, 'inconclusive', 'a pre-existing test failure is not a caught break');
      assert.equal(readFileSync(join(root, 'source.cjs'), 'utf8'), source);

      const noMutation = testCatchesBreak(root, [{ path: 'source.cjs', line: 99 }], [check]);
      ctx.recorder.event('quality-no-mutation', noMutation);
      assert.equal(noMutation.status, 'inconclusive', 'an unmutated line must not pass as evidence');
      assert.equal(readFileSync(join(root, 'source.cjs'), 'utf8'), source);
      return { ok: true, reason: 'actual tests distinguish a caught break, a survivor and inconclusive checks' };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

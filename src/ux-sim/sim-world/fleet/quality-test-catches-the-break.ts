// Exercise the shipped checker against actual commands and disposable mutations.
import assert from 'node:assert/strict';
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

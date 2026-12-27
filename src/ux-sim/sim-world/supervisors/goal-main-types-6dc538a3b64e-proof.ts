import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-6DC538A3B64E-PROOF',
  title: 'Scenario contexts expose unexpected product reads',
  async run(ctx) {
    const files: readonly [string, number][] = [
      ['src/land-guard/stale-base-revert.test.ts', 3],
      ['src/release-loop/land-repair-merged-filter.test.ts', 1],
      ['src/worker/fleet-decompose-live.test.ts', 1],
    ];
    for (const [path, expected] of files) {
      const source = ts.createSourceFile(path, readFileSync(resolve(path), 'utf8'), ts.ScriptTarget.Latest, true);
      let count = 0;
      function visit(node: ts.Node): void {
        if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'readProduct') count++;
        ts.forEachChild(node, visit);
      }
      visit(source);
      if (count !== expected) return simWorldFailure(`${path}: expected ${expected} explicit readProduct fixtures, observed ${count}`);
    }
    const seen = new Set<string>();
    const read = productReader(ctx.universeRoot, ctx.recorder, seen);
    let message = '';
    try { read('missing-product.ts'); } catch (error) { message = error instanceof Error ? error.message : String(error); }
    if (message !== 'product file expected an existing file, observed "missing-product.ts"' || seen.size !== 0) {
      return simWorldFailure(`missing product read must throw and record nothing: ${message}`);
    }
    ctx.recorder.event('main-types.context-fixtures', { checked: 5, missing: 'refused' });
    return { ok: true };
  },
}];

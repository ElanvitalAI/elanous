import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as previous } from './promise-kept-union-map-reduce-on-the-grid.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = join(import.meta.dir, '../../../..');

function retiredCalls(): string[] {
  const hits: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name) && !/\.(?:test|spec)\.[^.]+$/.test(entry.name)) {
        const text = readFileSync(path, 'utf8');
        const names = [['run', 'Union', 'Weave'].join(''), ['run', 'Union', 'Map'].join('')];
        if (!names.some(name => text.includes(name))) continue;
        const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
        function visit(node: ts.Node) {
          if (ts.isCallExpression(node)) {
            const callee = node.expression;
            const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
            if (name === ['run', 'Union', 'Weave'].join('') || name === ['run', 'Union', 'Map'].join('')) {
              const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
              hits.push(`${relative(root, path)}:${line}: ${name}`);
            }
          }
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
  }
  walk(join(root, 'src'));
  return hits;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-PROMISE-KEPT-UNION-MAP-REDUCE-ON-THE-GRID',
  title: 'Shipped Union preserves its grid results without retired entry calls',
  async run(ctx) {
    const calls = retiredCalls();
    if (calls.length) return simWorldFailure('Expected no calls to retired Union entries', `Observed: ${calls.join(', ')}`);
    return previous[0]!.run(ctx);
  },
}];

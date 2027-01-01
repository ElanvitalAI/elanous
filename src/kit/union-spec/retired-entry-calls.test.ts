import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const root = join(import.meta.dir, '../../..');
const retired = new Set(['runUnionWeave', 'runUnionMap']);

function calls(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      if (name && retired.has(name)) hits.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${name}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return hits;
}

describe('retired Union entries', () => {
  test('the check detects calls in the shipped entry but allows compatibility exports', () => {
    const path = 'src/kit/union-spec/weave.ts';
    expect(calls(path, 'export { executeShippedUnion as runUnionWeave };')).toEqual([]);
    expect(calls(path, 'return runUnionWeave(spec, root, port, options);')).toEqual([`${path}:1: runUnionWeave`]);
    expect(calls(path, 'port.runUnionMap(spec);')).toEqual([`${path}:1: runUnionMap`]);
  });

  test('product and scene code do not call the retired entries', () => {
    const hits: string[] = [];
    function walk(dir: string) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name) && !/\.(?:test|spec)\.[^.]+$/.test(entry.name)) {
          hits.push(...calls(relative(root, path), readFileSync(path, 'utf8')));
        }
      }
    }
    walk(join(root, 'src'));
    expect(hits).toEqual([]);
  }, 60000);
});

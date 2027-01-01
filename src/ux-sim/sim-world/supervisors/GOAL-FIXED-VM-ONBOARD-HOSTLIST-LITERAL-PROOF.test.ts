import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { join } from 'node:path';
import ts from 'typescript';
import { scene } from './GOAL-FIXED-VM-ONBOARD-HOSTLIST-LITERAL-PROOF.js';

test('reserved fixed VM → measured → released and ready → enrolled', async () => {
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'fixed-onboard-'));
  try { expect((await scene(root)).verdict).toBe('ready'); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

function literalLists(source: string) {
  const lists: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isArrayLiteralExpression(node) && node.elements.length && node.elements.every(ts.isStringLiteralLike))
      lists.push(node.getText());
    ts.forEachChild(node, visit);
  }
  visit(ts.createSourceFile('onboard.ts', source, ts.ScriptTarget.Latest, true));
  return lists;
}

test('no literal host arrays in onboard or guardian selection, including inline sets', () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, '../../..', path), 'utf8');
  const cli = read('cli/res-cli.ts').split("res.command('onboard ")[1]!.split('\n    });')[0]!;
  const driver = read('res-graphs/onboard-door.ts');
  expect(literalLists(driver)).toEqual(["['gate', 'test']", "['versions']"]);
  expect(literalLists(read('guardian-agent/hosts.ts'))).toEqual([]);
  for (const code of [cli, read('guardian-agent/hosts.ts'), read('kit/resource-facts/sweep-hosts.ts'), read('kit/resource-facts/availability-pulse.ts')])
    expect(literalLists(code)).toEqual([]);
  expect(literalLists('new Set(["' + crypto.randomUUID() + '"])')).toHaveLength(1);
});

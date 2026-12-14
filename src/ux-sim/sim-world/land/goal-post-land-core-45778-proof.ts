import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { BUILTIN_KIT_KINDS } from '../../../graph-kinds/registry.js';
import { INSTALLED_KITS } from '../../../loop-agent/v3/node-kinds.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45778-PROOF',
  title: 'Builtin kit registration test detects every missing kit',
  async run(ctx) {
    const path = join(import.meta.dir, '../../../graph-runner/kit-node-kinds.test.ts');
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    let body: string | undefined;
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'test' &&
          ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith('registers receipt, host-pick') &&
          node.arguments[1] && ts.isArrowFunction(node.arguments[1]) && ts.isBlock(node.arguments[1].body)) {
        body = node.arguments[1].body.getText(source).slice(1, -1);
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (!body) return { ok: false, diff: 'Registration test callback not found' };
    const execute = new Function('BUILTIN_KIT_KINDS', 'INSTALLED_KITS', 'hasNodeKind', 'getNodeKind', 'expect', body);
    const six = ['receipt', 'host-pick', 'reap', 'mail-route', 'trigger-lock', 'secret-lease'];
    const synthetic = [...six, 'synthetic-future-kit'].map(kit => ({ kit, kind: `kit:${kit}` }));
    const check = (installed: string[]) => {
      try {
        execute(synthetic, installed, () => true, (_engine: string, kind: string) => ({ run: { kit: { name: kind.slice(4) } } }),
          (actual: unknown) => ({
            toContain(expected: unknown) { if (!Array.isArray(actual) || !actual.includes(expected)) throw new Error(`missing ${expected}`); },
            toBe(expected: unknown) { if (actual !== expected) throw new Error('unexpected boolean'); },
            toEqual(expected: unknown) { if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('unexpected mapping'); },
          }));
        return true;
      } catch { return false; }
    };
    if (!check(synthetic.map(x => x.kit))) return { ok: false, diff: 'All registered synthetic kits should pass' };
    for (const item of synthetic) {
      if (check(synthetic.filter(x => x !== item).map(x => x.kit))) return { ok: false, diff: `Missing ${item.kit} was not detected` };
    }
    const missing = BUILTIN_KIT_KINDS.filter(item => !INSTALLED_KITS.includes(item.kit)).map(item => item.kit);
    ctx.recorder.event('post-land.builtin-kit-baseline', { missing, syntheticMissingDetected: synthetic.length });
    if (missing.length > 0) return { ok: false, diff: `Missing installed builtin kits: ${missing.join(', ')}` };
    return { ok: true };
  },
}];

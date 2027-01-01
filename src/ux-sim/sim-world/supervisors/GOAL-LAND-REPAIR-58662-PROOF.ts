import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
// The tests of #58662, by name: they are still there and pass, whatever main adds beside them.
const kept = [
  'failed device probe does not turn a failed PC into success',
  'initial probe failure records failure without executing the stage',
  'unknown device probe does not run a fresh stage',
  'unknown interrupted stage is not executed again',
  'interrupted stage already completed on device is not executed twice',
  'malformed adapter success is not recorded as a completed stage',
];
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

// Compare the whole test, not just its name: removing or weakening an assertion
// under an unchanged title must not count as keeping it. This is the landed
// version of #62028, not a substitute for the unavailable original PR head.
const landedRepair = '375b4fce46039ded7713a3cc8d9afc63d3ec954b';
function testBodies(source: string): Map<string, string> {
  const file = ts.createSourceFile('office-rollout.test.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const printer = ts.createPrinter({ removeComments: true });
  const bodies = new Map<string, string>();
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'test'
      && node.arguments.length >= 2 && ts.isStringLiteral(node.arguments[0]!)) {
      const name = node.arguments[0].text;
      if (bodies.has(name)) throw new Error(`duplicate test: ${name}`);
      bodies.set(name, printer.printNode(ts.EmitHint.Unspecified, node.arguments[1]!, file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return bodies;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58662-PROOF',
  title: 'Office rollout merge retains the PR assertions and reaches the landing gate',
  async run(ctx) {
    try {
      const head = git('rev-parse', 'HEAD');
      const current = readFileSync(resolve(repo, 'src/ops/office-rollout.test.ts'), 'utf8');
      const gone = kept.filter(name => !current.includes(`test('${name}'`));
      if (gone.length) throw new Error(`PR test missing: ${gone.join(', ')}`);
      const baseline = testBodies(git('show', `${landedRepair}:src/ops/office-rollout.test.ts`));
      const actual = testBodies(current);
      for (const name of kept) {
        const expected = baseline.get(name), observed = actual.get(name);
        if (!expected || expected !== observed) throw new Error(`test ${name}: expected unchanged landed test body, observed ${observed ? 'changed body' : 'missing body'}`);
      }
      execFileSync('bun', ['test', 'src/ops/office-rollout.test.ts'], { cwd: repo, stdio: 'pipe' });
      const seen: string[] = [];
      const result = await landOwned({
        ledger: () => {}, systemSharePct: () => 100, unnamedKinds: () => [], landsLeft: () => 1,
        proofOnly: () => null,
        headVerdict: car => { seen.push(car.head); return 'green'; },
        land: async car => ({ landed: car.head === head, detail: 'merged' }),
      }, { pr: 58662, head } as never, { checks: FAST_CHECKS } as never);
      if (!result.landed || seen.length !== 1 || seen[0] !== head) throw new Error('landing did not read repaired head');
      ctx.recorder.event('land-repair-58662', { tests: kept.length, headRead: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];

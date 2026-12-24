import ts from 'typescript';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { trainBundleLine } from '../../../fed-state/fed-cli.js';
import { simWorldScenarios as trainScenarios } from './LAND-TRAIN-BATCH-ZERO.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-3A3E2ADCDD46-PROOF',
  title: 'Train supply verdict keeps its literal type and real KPI behavior',
  async run(ctx) {
    const path = 'src/fed-state/fed-cli.ts';
    const source = ts.createSourceFile(path, ctx.readProduct(path), ts.ScriptTarget.Latest, true);
    const verdicts: ts.VariableDeclaration[] = [];
    function visit(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'supplyVerdict') verdicts.push(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (verdicts.length !== 1) return simWorldFailure(`expected one supply verdict declaration, observed ${verdicts.length}`);
    const annotation = verdicts[0]?.type;
    const literals = annotation && ts.isUnionTypeNode(annotation)
      ? annotation.types.flatMap(type => ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? [type.literal.text] : []).sort()
      : [];
    const expected = ['normal supply', 'supply starvation', 'unmeasured'];
    if (JSON.stringify(literals) !== JSON.stringify(expected)) {
      return simWorldFailure(`supply verdict type expected ${JSON.stringify(expected)}, observed ${JSON.stringify(literals)}`);
    }
    const now = new Date('2026-12-19T06:00:00Z');
    const missingPath = join(ctx.universeRoot, 'missing-train.jsonl');
    const missing = trainBundleLine(now, 1, missingPath);
    if (missing !== null) return simWorldFailure('missing train ledger must not produce a measured verdict');
    const emptyPath = join(ctx.universeRoot, 'empty-train.jsonl');
    writeFileSync(emptyPath, '');
    const empty = trainBundleLine(now, 1, emptyPath);
    if (!empty || empty.kpi.supplyVerdict !== 'unmeasured' || empty.kpi.flow.takes !== 0) {
      return simWorldFailure(`empty train ledger expected 0 takes and unmeasured, observed ${JSON.stringify(empty?.kpi ?? null)}`);
    }
    const train = trainScenarios.find(scene => scene.id === 'LAND-TRAIN-BATCH-ZERO');
    if (!train) return simWorldFailure('expected the real land-train scene, observed missing');
    const outcome = await train.run(ctx);
    if (!outcome.ok) return outcome;
    ctx.recorder.event('main-types.train-proof', { literals, train: 'pass' });
    return { ok: true };
  },
}];

// Exercise the original anchor scene and pin the required host fields at its provider call.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { simWorldScenarios as anchorScenes } from '../enterprise/rtcu-element-anchor-stable.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-10944AEA1662-PROOF',
  title: 'Computer use recipe host type and replay',
  async run(ctx) {
    const source = readFileSync(new URL('../enterprise/rtcu-element-anchor-stable.ts', import.meta.url), 'utf8');
    const file = ts.createSourceFile('anchor.ts', source, ts.ScriptTarget.Latest, true);
    let hostFields: string[] = [];
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        && node.expression.text === 'createComputerUseProvider') {
        const host = node.arguments[0];
        if (host && ts.isObjectLiteralExpression(host)) {
          hostFields = host.properties.flatMap(property => property.name && ts.isIdentifier(property.name) ? [property.name.text] : []);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    const hasHost = ['gateway', 'policy', 'bind', 'recipeStore', 'recipeDriver'].every(field => hostFields.includes(field));
    ctx.recorder.event('recipe.host.fields', { hasHost, hostFields });
    if (!hasHost) return simWorldFailure('recipe host fields missing', 'recipe host fields missing');
    const scene = anchorScenes.find(item => item.id === 'RTCU-ELEMENT-ANCHOR-STABLE');
    if (!scene) return simWorldFailure('anchor scene missing', 'anchor scene missing');
    return scene.run(ctx);
  },
}];

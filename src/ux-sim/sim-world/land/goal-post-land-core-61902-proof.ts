import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as previous } from './post-land-core-58518-rest-e1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-61902-PROOF',
  title: 'The existing GitRun stub passes strict TypeScript without changing land results',
  async run(ctx) {
    const target = readFileSync(join(root, 'src/ux-sim/sim-world/land/post-land-core-58518-rest-e1.ts'), 'utf8');
    const declaration = readFileSync(join(root, 'src/land-graph/landed-local.ts'), 'utf8');
    const ast = ts.createSourceFile('landed-local.ts', declaration, ts.ScriptTarget.Latest, true);
    const alias = ast.statements.find((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && s.name.text === 'GitRun');
    if (!alias) return simWorldFailure('GitRun declaration missing');
    const dir = mkdtempSync(join(ctx.universeRoot, 'strict-gitrun-'));
    try {
    const put = (path: string, text: string) => { const file = join(dir, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
    put('src/land-graph/landed-local.ts', alias.getText(ast));
    put('src/land-graph/post-land-main.ts', 'export const gitMainLandReads = (_git: unknown): any => ({});');
    put('src/ux-sim/sim-world/land/goal-post-land-core-58518-proof.ts', 'export const simWorldScenarios: any[] = [];');
    put('src/ux-sim/sim-world/types.ts', 'export interface SimWorldScenario { id: string; title: string; run(ctx: any): Promise<any> }');
    const file = join(dir, 'src/ux-sim/sim-world/land/post-land-core-58518-rest-e1.ts');
    const errors = (source: string) => {
      put('src/ux-sim/sim-world/land/post-land-core-58518-rest-e1.ts', source);
      const program = ts.createProgram([file], { strict: true, noEmit: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS });
      return program.getSemanticDiagnostics(program.getSourceFile(file)).map(d => ({ code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, ' ') }));
    };
    const actual = errors(target);
    const synthetic = errors(target + "\nconst bad: ReturnType<GitRun> = { status: 0, stderr: '' };\n");
    const sourceAst = ts.createSourceFile(file, target, ts.ScriptTarget.Latest, true);
    let unsupported = false;
    const visitStrict = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(sourceAst) === 'git' && node.initializer && ts.isArrowFunction(node.initializer)) {
        const body = node.initializer.body;
        const expression = ts.isParenthesizedExpression(body) ? body.expression : body;
        if (ts.isObjectLiteralExpression(expression)) unsupported = expression.properties.some(p => 'name' in p && p.name?.getText(sourceAst) === 'stderr');
      }
      ts.forEachChild(node, visitStrict);
    };
    visitStrict(sourceAst);
    ctx.recorder.event('strict-gitrun', { actual, synthetic, unsupported });
    if (!synthetic.some(d => d.code === 2353 && d.message.includes('stderr'))) return simWorldFailure(`synthetic excess property was not rejected: ${JSON.stringify(synthetic)}`);
    if (actual.length !== 0) return simWorldFailure(`strict GitRun source diagnostics: ${JSON.stringify(actual)}`);
    if (unsupported) return simWorldFailure('GitRun stub returns unsupported stderr');
    const path = new URL('./post-land-core-58518-rest-e1.ts', import.meta.url);
    const source = ts.createSourceFile(path.pathname, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    let properties: string[] | undefined;
    function visit(node: ts.Node): void {
      if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'git' && node.initializer && ts.isArrowFunction(node.initializer)) {
        const body = node.initializer.body;
        if (ts.isParenthesizedExpression(body) && ts.isObjectLiteralExpression(body.expression)) properties = body.expression.properties.map(p => p.name?.getText(source) ?? '');
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    if (JSON.stringify(properties) !== JSON.stringify(['status', 'stdout'])) return simWorldFailure('GitRun mock return properties differ', JSON.stringify(properties));
    const scene = previous.find(s => s.id === 'POST-LAND-CORE-58518-REST-E1');
    if (!scene) return simWorldFailure('existing land scene missing');
    const result = await scene.run({ ...ctx, universeRoot: dir });
    if (result.ok !== true) return simWorldFailure(`existing land scene failed: ${JSON.stringify(result)}`);
    ctx.recorder.event('git-run-return-shape', { properties });
    return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];

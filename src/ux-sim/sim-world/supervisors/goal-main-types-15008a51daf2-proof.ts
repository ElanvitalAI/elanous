import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { simWorldScenarios as recoveryScenarios } from '../ops/immune-failure-to-struct-p0.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-15008A51DAF2-PROOF',
  title: 'The recovery test uses a valid config override source',
  async run(ctx) {
    const test = readFileSync('src/ux-sim/sim-world/ops/immune-failure-to-struct-p0.test.ts', 'utf8');
    const config = readFileSync('src/elanous-config-dir.ts', 'utf8');
    const testAst = ts.createSourceFile('test.ts', test, ts.ScriptTarget.Latest, true);
    const configAst = ts.createSourceFile('config.ts', config, ts.ScriptTarget.Latest, true);
    const calls: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'setElanousConfigDir' && node.arguments[0]?.getText(testAst) === 'root') calls.push(node);
      ts.forEachChild(node, visit);
    };
    visit(testAst);
    const alias = configAst.statements.find((node): node is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(node) && node.name.text === 'ConfigDirOverrideSource');
    const setter = configAst.statements.find((node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === 'setElanousConfigDir');
    if (calls.length !== 1 || !alias || !setter || setter.parameters.length !== 2) return simWorldFailure('typecheck input missing', 'Expected one target call and the actual setter declaration');
    const sourceType = setter.parameters[1].type;
    if (!sourceType) return simWorldFailure('typecheck input missing', 'Setter source type is missing');
    const text = `${alias.getText(configAst)}\ndeclare function setElanousConfigDir(dir: string, source?: ${sourceType.getText(configAst)}): void;\ndeclare const root: string;\n${calls[0].getText(testAst)};`;
    const file = '/virtual/recovery-typecheck.ts';
    const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, types: [] };
    const host = ts.createCompilerHost(options);
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (name, version, onError, shouldCreateNewSourceFile) => name === file ? ts.createSourceFile(name, text, version, true) : original(name, version, onError, shouldCreateNewSourceFile);
    const program = ts.createProgram([file], options, host);
    const diagnostics = ts.getPreEmitDiagnostics(program).map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    ctx.recorder.event('target-type-diagnostics', { diagnostics });
    if (diagnostics.length !== 0) return simWorldFailure(diagnostics.join('\n'), 'target typecheck failed');
    const child = Bun.spawn(['bun', 'test', 'src/ux-sim/sim-world/ops/immune-failure-to-struct-p0.test.ts'], {
      env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    ctx.recorder.event('recovery-test', { code, stdout, stderr });
    if (code === 0) {
      const recovery = recoveryScenarios.find(scene => scene.id === 'IMMUNE-FAILURE-TO-STRUCT-P0');
      if (!recovery) return simWorldFailure('recovery scene missing', 'IMMUNE-FAILURE-TO-STRUCT-P0');
      return recovery.run(ctx);
    }
    return code === 0 ? { ok: true } : simWorldFailure('recovery test failed', `${stdout}\n${stderr}`);
  },
}];

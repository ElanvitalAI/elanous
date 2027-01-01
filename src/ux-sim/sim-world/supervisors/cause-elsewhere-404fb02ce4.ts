// CAUSE-ELSEWHERE-404FB02CE4: check the real call with an augmented ProcessEnv.
import ts from 'typescript';
import { resolve } from 'node:path';
import { repairsItself } from '../../../nexus/worker-registry/mend.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-404FB02CE4',
  title: 'Worker repair accepts an empty environment',
  async run(ctx) {
    const root = process.cwd();
    const mend = resolve(root, 'src/nexus/worker-registry/mend.ts');
    const live = resolve(root, 'src/kit/heavy-offload/live.ts');
    const ambient = resolve(ctx.universeRoot, 'environment.d.ts');
    const stub = resolve(ctx.universeRoot, 'external.ts');
    const env = 'declare namespace NodeJS { interface ProcessEnv { [key: string]: string | undefined; NODE_ENV: "development" | "production" | "test" } type Platform = string; interface ErrnoException { code?: string } } declare const process: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform };';
    const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, types: [] };
    const host = ts.createCompilerHost(options);
    const read = host.readFile.bind(host), exists = host.fileExists.bind(host);
    host.readFile = file => file === ambient ? env : file === stub ? 'export {}' : read(file);
    host.fileExists = file => file === ambient || file === stub || exists(file);
    host.resolveModuleNames = names => names.map(name => ({ resolvedFileName: name.endsWith('heavy-offload/live.js') ? live : stub, extension: ts.Extension.Ts }));
    const program = ts.createProgram([mend, ambient], options, host);
    const source = program.getSourceFile(mend);
    if (!source) return simWorldFailure('mend.ts could not be read');
    const callsFound: ts.CallExpression[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'onHq' && node.arguments.length === 1 && ts.isObjectLiteralExpression(node.arguments[0]!) && node.arguments[0]!.properties.length === 0) callsFound.push(node);
      ts.forEachChild(node, visit);
    };
    visit(source);
    const call = callsFound[0];
    if (!call || callsFound.length !== 1) return simWorldFailure('expected exactly one empty onHq call');
    const start = call.getStart(source), end = call.getEnd();
    const errors = program.getSemanticDiagnostics(source).filter(d => d.start !== undefined && d.start >= start && d.start < end);
    if (errors.length) return simWorldFailure(`empty environment typecheck: ${ts.flattenDiagnosticMessageText(errors[0]!.messageText, ' ')}`);
    const calls: string[] = [];
    const server = await repairsItself('linux', { ELANOUS_HOST_ROLE: 'server' }, env => { calls.push(JSON.stringify(env)); return false; });
    const mac = await repairsItself('darwin', {}, () => { throw new Error('must not ask on macOS'); });
    if (!server || mac || JSON.stringify(calls) !== '["{\\"ELANOUS_HOST_ROLE\\":\\"server\\"}","{}"]') return simWorldFailure(`repair decisions or calls changed: ${server}, ${mac}, ${JSON.stringify(calls)}`);
    return { ok: true };
  },
}];

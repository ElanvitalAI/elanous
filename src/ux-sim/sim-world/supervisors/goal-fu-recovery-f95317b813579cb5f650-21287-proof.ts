// GOAL-FU-RECOVERY-F95317B813579CB5F650-21287-PROOF — Worker repair accepts empty env without NODE_ENV
import ts from 'typescript';
import { resolve } from 'node:path';
import { repairsItself } from '../../../nexus/worker-registry/mend.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-F95317B813579CB5F650-21287-PROOF',
    title: 'Worker repair accepts empty env without NODE_ENV',
    async run(ctx) {
      const root = process.cwd();
      const mend = resolve(root, 'src/nexus/worker-registry/mend.ts');
      const live = resolve(root, 'src/kit/heavy-offload/live.ts');
      const ambient = resolve(ctx.universeRoot, 'environment.d.ts');
      const stub = resolve(ctx.universeRoot, 'external.ts');
      const envDts =
        'declare namespace NodeJS { interface ProcessEnv { [key: string]: string | undefined; NODE_ENV: "development" | "production" | "test" } type Platform = string; interface ErrnoException { code?: string } } declare const process: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform };';
      const options: ts.CompilerOptions = {
        noEmit: true,
        strict: true,
        skipLibCheck: true,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        types: [],
      };
      const host = ts.createCompilerHost(options);
      const read = host.readFile.bind(host);
      const exists = host.fileExists.bind(host);
      host.readFile = (file) => (file === ambient ? envDts : file === stub ? 'export {}' : read(file));
      host.fileExists = (file) => file === ambient || file === stub || exists(file);
      host.resolveModuleNames = (names) =>
        names.map((name) => ({
          resolvedFileName: name.endsWith('heavy-offload/live.js') ? live : stub,
          extension: ts.Extension.Ts,
        }));
      const program = ts.createProgram([mend, ambient], options, host);
      const source = program.getSourceFile(mend);
      if (!source) return simWorldFailure('mend.ts could not be read', 'mend.ts missing');

      const emptyOnHqCalls: ts.CallExpression[] = [];
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          node.expression.getText(source) === 'onHq' &&
          node.arguments.length === 1 &&
          ts.isObjectLiteralExpression(node.arguments[0]!) &&
          node.arguments[0]!.properties.length === 0
        ) {
          emptyOnHqCalls.push(node);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      const call = emptyOnHqCalls[0];
      if (!call || emptyOnHqCalls.length !== 1) {
        return simWorldFailure('expected exactly one empty onHq({}) call in mend.ts', 'missing onHq({}) call');
      }
      const start = call.getStart(source);
      const end = call.getEnd();
      const errors = program
        .getSemanticDiagnostics(source)
        .filter((d) => d.start !== undefined && d.start >= start && d.start < end);
      ctx.recorder.event('typecheck', { diagnostics: errors.length });
      if (errors.length > 0) {
        const msg = ts.flattenDiagnosticMessageText(errors[0]!.messageText, ' ');
        return simWorldFailure(`empty environment typecheck failed: ${msg}`, msg);
      }

      const seenEnvs: string[] = [];
      const server = await repairsItself('linux', { ELANOUS_HOST_ROLE: 'server' }, (env) => {
        seenEnvs.push(JSON.stringify(env));
        return false;
      });
      const hq = await repairsItself('linux', { ELANOUS_HOST_ROLE: 'hq' }, (env) => env.ELANOUS_HOST_ROLE === 'hq');
      const mac = await repairsItself('darwin', {}, () => {
        throw new Error('must not ask on macOS');
      });
      ctx.recorder.event('runtime', { server, hq, mac, seenEnvs });
      if (!server || hq || mac || JSON.stringify(seenEnvs) !== '["{\\"ELANOUS_HOST_ROLE\\":\\"server\\"}","{}"]') {
        return simWorldFailure(
          `repairsItself mismatch: server=${server} hq=${hq} mac=${mac} seen=${JSON.stringify(seenEnvs)}`,
          'repairsItself behavior mismatch',
        );
      }
      return { ok: true };
    },
  },
];

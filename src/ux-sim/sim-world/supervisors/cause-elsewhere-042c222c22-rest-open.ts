// CAUSE-ELSEWHERE-042C222C22-REST-OPEN — RELEASE-CUT-USE-DEVBUMP-HEALER spawnSync calls satisfy ProcessEnv NODE_ENV
import ts from 'typescript';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as healerScenarios } from './RELEASE-CUT-USE-DEVBUMP-HEALER.js';

const CHILD_PROCESS_DTS = `
export interface SpawnSyncOptions {
  cwd?: string | URL;
  env?: NodeJS.ProcessEnv;
  encoding?: BufferEncoding | 'buffer' | null;
}
export interface SpawnSyncReturns<T> {
  status: number | null;
  stdout: T;
  stderr: T;
  error?: Error;
}
export function spawnSync(command: string, args?: readonly string[], options?: SpawnSyncOptions): SpawnSyncReturns<string | Buffer>;
`;

const AMBIENT_NODE_DTS = `
declare namespace NodeJS {
  interface ProcessEnv {
    [key: string]: string | undefined;
  }
}
declare const process: { env: NodeJS.ProcessEnv; execPath: string };
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-042C222C22-REST-OPEN',
    title: 'RELEASE-CUT-USE-DEVBUMP-HEALER spawnSync calls satisfy ProcessEnv NODE_ENV',
    async run(ctx) {
      try {
        const root = resolve(import.meta.dir, '../../../..');
        const target = join(root, 'src/ux-sim/sim-world/supervisors/RELEASE-CUT-USE-DEVBUMP-HEALER.ts');
        const mirror = readFileSync(join(root, 'types/next-process-env-mirror.d.ts'), 'utf8');
        const ambient = join(ctx.universeRoot, 'ambient.d.ts');
        const childProcess = join(ctx.universeRoot, 'child_process.d.ts');
        const stub = join(ctx.universeRoot, 'external.ts');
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
        host.readFile = file =>
          file === ambient ? `${AMBIENT_NODE_DTS}\n${mirror}`
            : file === childProcess ? CHILD_PROCESS_DTS
              : file === stub ? 'export {};'
                : read(file);
        host.fileExists = file =>
          file === ambient || file === childProcess || file === stub || exists(file);
        host.resolveModuleNames = names =>
          names.map(name => ({
            resolvedFileName: name === 'node:child_process' ? childProcess : stub,
            extension: name === 'node:child_process' ? ts.Extension.Dts : ts.Extension.Ts,
          }));
        const program = ts.createProgram([target, ambient], options, host);
        const source = program.getSourceFile(target);
        if (!source) return simWorldFailure('RELEASE-CUT-USE-DEVBUMP-HEALER.ts could not be read');

        const spawnCalls: ts.CallExpression[] = [];
        const visit = (node: ts.Node): void => {
          if (ts.isCallExpression(node) && node.expression.getText(source) === 'spawnSync') {
            spawnCalls.push(node);
          }
          ts.forEachChild(node, visit);
        };
        visit(source);
        assert.equal(spawnCalls.length, 3, `expected 3 spawnSync calls, got ${spawnCalls.length}`);

        const diagnostics = program.getSemanticDiagnostics(source);
        const spawnErrors = diagnostics.filter(d => {
          if (d.start === undefined) return false;
          return spawnCalls.some(call => d.start! >= call.getStart(source) && d.start! < call.getEnd());
        });
        if (spawnErrors.length > 0) {
          const formatted = spawnErrors
            .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`)
            .join('; ');
          return simWorldFailure(`spawnSync overload errors (${spawnErrors.length}): ${formatted}`);
        }

        const proofScene = healerScenarios.find(s => s.id === 'GOAL-LAND-REPAIR-45727-PROOF');
        assert.ok(proofScene, 'GOAL-LAND-REPAIR-45727-PROOF scene must exist');
        const proofResult: { readonly ok: boolean; readonly diff?: string } = await proofScene.run(ctx);
        assert.equal(proofResult.ok, true, `GOAL-LAND-REPAIR-45727-PROOF failed: ${proofResult.diff ?? 'unknown'}`);

        ctx.recorder.event('cause-elsewhere.042c222c22.rest-open', {
          spawnCalls: spawnCalls.length,
          spawnErrors: spawnErrors.length,
          proofOk: proofResult.ok,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      }
    },
  },
];

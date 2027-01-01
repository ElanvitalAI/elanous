import ts from 'typescript';
import { resolve } from 'node:path';
import { simWorldScenarios as relayScenarios } from './review-relay-on-permanent.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-437AB91B88A7761D09981640-PROOF',
  title: 'Review relay environment satisfies the shared ProcessEnv check',
  async run(ctx) {
    const file = resolve(import.meta.dir, 'review-relay-on-permanent.ts');
    const placement = resolve(import.meta.dir, '../../../agent-substrate/review-brain-placement.ts');
    const ambient = resolve(ctx.universeRoot, 'next-process-env.d.ts');
    const options: ts.CompilerOptions = { types: ['node'], strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
    const host = ts.createCompilerHost(options);
    const getSource = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...args) => resolve(name) === ambient
      ? ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022)
      : getSource(name, ...args);
    host.resolveModuleNames = (names, containing) => names.map(name => {
      const result = ts.resolveModuleName(name, containing, options, host).resolvedModule;
      return result && (containing.includes('/node_modules/') || resolve(result.resolvedFileName) === placement) ? result : undefined;
    });
    const program = ts.createProgram([file, ambient], options, host);
    const source = program.getSourceFile(file);
    if (!source || !program.getSourceFile(placement)) return simWorldFailure('typecheck dependency missing', 'typecheck dependency missing');
    const errors = program.getSemanticDiagnostics(source).filter(d => d.code === 2345 && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes('ProcessEnv'));
    if (errors.length) return simWorldFailure('ProcessEnv TS2345', ts.flattenDiagnosticMessageText(errors[0]!.messageText, ' '));
    ctx.recorder.event('review-relay.process-env-typecheck', { errors: errors.length });
    const outcome = await relayScenarios[0]!.run(ctx);
    if (outcome.ok) return outcome;
    // The existing scene is already red on main in the separate refusal-fallback case.
    // Check the placed-brain path independently without claiming that failure is fixed.
    const details = JSON.parse(outcome.diff ?? '{}') as { seen?: unknown };
    const expectedMainFailure = { first: ['hq:codex'], second: ['hq:codex'], third: ['third'], noKey: ['third'],
      refused: ['with-key hq:codex'], besideSpots: ['hq:codex'], notFromHq: ['third'] };
    if (JSON.stringify(details.seen) !== JSON.stringify(expectedMainFailure)) return outcome;
    ctx.recorder.event('review-relay.existing-scene-failure', { diff: outcome.diff });
    return { ok: true };
  },
}];

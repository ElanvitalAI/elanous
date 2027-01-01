import ts from 'typescript';
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as doctor } from './DOCTOR-PROBE-ORPHAN.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-043CC28C3B194D9BC8A6-20716-PROOF',
  title: 'Doctor probe fixture typechecks with required NODE_ENV and still exercises recovery',
  async run(ctx) {
    const file = resolve(import.meta.dir, 'DOCTOR-PROBE-ORPHAN.ts');
    const ambient = resolve(import.meta.dir, '__doctor_process_env__.d.ts');
    const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true, types: ['node', 'bun'] };
    const host = ts.createCompilerHost(options);
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, ...args) => resolve(name) === ambient
      ? ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022)
      : read(name, ...args);
    const program = ts.createProgram([file, ambient], options, host);
    const source = program.getSourceFile(file);
    if (!source) return simWorldFailure('doctor fixture missing', file);
    const errors = program.getSemanticDiagnostics(source).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).filter(text => text.includes('NODE_ENV'));
    if (errors.length) return simWorldFailure('doctor fixture fails required NODE_ENV typecheck', errors.join('\n'));
    const result = await doctor[0]!.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('doctor-fixture-typecheck-and-recovery', { errors: 0, recovered: true });
    return { ok: true };
  },
}];

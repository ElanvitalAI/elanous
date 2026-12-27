import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as repairScenes } from './DR-REPAIR-WAITS-BEFORE-VERIFIED.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Partial proof: DR's async contract and the FAIL-STRUCT focused type error.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-92251F8D08B8-PROOF',
  title: 'DR repair scene returns its promised outcome',
  async run(ctx) {
    // Type-check just the real Row declaration and the scene's pre-repair function, not the repository.
    const root = resolve(import.meta.dir, '../../../..');
    const rowsSource = readFileSync(join(root, 'src/land-graph/train/refusals.ts'), 'utf8');
    const proofSource = readFileSync(join(root, 'src/ux-sim/sim-world/supervisors/goal-fail-struct-b27946ac1f99ad8ab003-3213-proof.ts'), 'utf8');
    const row = rowsSource.match(/export type Row = [^\n]+/)?.[0];
    const fn = proofSource.match(/const preRepair = \(row: Row\)[\s\S]*?\n    };/)?.[0];
    if (!row || !fn) return simWorldFailure('FAIL-STRUCT declarations missing', 'FAIL-STRUCT declarations missing');
    const file = join(ctx.universeRoot, 'focused-types.ts');
    const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, types: [] };
    const host = ts.createCompilerHost(options);
    const getSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (name, language, ...rest) => name === file
      ? ts.createSourceFile(name, `${row}\n${fn}`, language, true)
      : getSourceFile(name, language, ...rest);
    const fileExists = host.fileExists.bind(host);
    host.fileExists = name => name === file || fileExists(name);
    const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([file], options, host));
    if (diagnostics.length !== 0) {
      const details = diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ');
      return simWorldFailure('FAIL-STRUCT focused TypeScript check failed', details);
    }
    ctx.recorder.event('fail-struct.types', { diagnostics: 0 });
    const scene = repairScenes[0];
    if (!scene) return simWorldFailure('DR repair scene missing', 'DR repair scene missing');
    const pending: unknown = scene.run(ctx);
    if (!(pending instanceof Promise)) return simWorldFailure('DR repair scene did not return a Promise', 'DR repair scene did not return a Promise');
    const outcome = await pending;
    if (!outcome || typeof outcome !== 'object' || !('ok' in outcome) || outcome.ok !== true) {
      return simWorldFailure('DR repair scene did not pass', JSON.stringify(outcome));
    }
    ctx.recorder.event('dr-repair.promise', { promised: true, passed: true });
    return { ok: true };
  },
}];

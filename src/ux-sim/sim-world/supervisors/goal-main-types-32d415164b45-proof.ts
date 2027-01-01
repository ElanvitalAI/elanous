import { join, resolve } from 'node:path';
import ts from 'typescript';
import { graphCutScene } from './RELEASE-CUT-USE-DEVBUMP-HEALER.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-32D415164B45-PROOF',
  title: 'Release cut scene has no duplicate object properties',
  async run(ctx) {
    const target = resolve(import.meta.dir, 'RELEASE-CUT-USE-DEVBUMP-HEALER.ts');
    const options: ts.CompilerOptions = { noEmit: true, noResolve: true, skipLibCheck: true, types: [] };
    const program = ts.createProgram([target], options);
    const source = program.getSourceFile(target);
    if (!source) return simWorldFailure('Release cut scene source missing');
    const duplicates = program.getSemanticDiagnostics(source).filter(diagnostic => diagnostic.code === 1117);
    if (duplicates.length !== 0) return simWorldFailure(`TS1117: duplicate object property (${duplicates.length})`);
    const observed = graphCutScene(join(ctx.universeRoot, 'release'), '0.4.12-dev.0', true, false);
    if (observed.mainVersion !== '0.4.13-dev.0' || observed.cutVersion !== '0.4.13' || !observed.cutFromMain || !observed.prepFailureRetryable)
      return simWorldFailure(`Release cut failed: ${JSON.stringify(observed)}`);
    ctx.recorder.event('release-cut-types', { duplicateProperties: 0, mainVersion: observed.mainVersion, cutVersion: observed.cutVersion });
    return { ok: true };
  },
}];

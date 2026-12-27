// Check the actual recorded source with TypeScript, then restore its former return type in memory to pin the regression.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/judge/SCENE-READ-WHERE-IT-STANDS.ts';
const path = resolve(root, target);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-E5609D65D7E031D6BE2D-PROOF',
  title: 'The scene reader keeps its trusted judgment type',
  async run(ctx) {
    const failures: string[] = [];
    const config = ts.parseConfigFileTextToJson(resolve(root, 'tsconfig.json'), ctx.readProduct('tsconfig.json'));
    if (config.error) return simWorldFailure('Cannot parse TypeScript configuration', 'invalid-config');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length || !parsed.options.strict) return simWorldFailure('Strict TypeScript configuration missing or invalid', 'invalid-config');
    // Sim sources are not product files and cannot be read through the product evidence door.
    const original = readFileSync(path, 'utf8');
    const narrowed = 'Promise<TrustedSplitJudgment>';
    const old = 'Promise<SplitJudgment>';
    if (!original.includes(narrowed)) return simWorldFailure('Trusted return type missing', 'missing-repair');
    const host = ts.createCompilerHost({ ...parsed.options, noEmit: true });
    const realRead = host.readFile.bind(host);
    let source = original;
    host.readFile = file => resolve(file) === path ? source : realRead(file);
    const diagnostics = () => {
      const program = ts.createProgram([path], { ...parsed.options, noEmit: true }, host);
      const file = program.getSourceFile(path);
      if (!file) throw new Error('Target source missing from compiler program');
      return [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)].map(d => d.code);
    };
    const current = diagnostics();
    if (current.length !== 0) failures.push(`Current source diagnostics: ${current.join(', ')}`);
    source = original.replace(narrowed, old);
    const reverted = diagnostics();
    if (!reverted.includes(2339)) failures.push(`Reverted source did not reproduce TS2339: ${reverted.join(', ')}`);
    ctx.recorder.event('scene-reader-typecheck', { current, reverted });
    return failures.length ? simWorldFailure(failures.join('\n'), 'scene-reader-typecheck') : { ok: true };
  },
}];

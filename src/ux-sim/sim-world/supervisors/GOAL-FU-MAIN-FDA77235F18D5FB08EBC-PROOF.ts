// GOAL-FU-MAIN-FDA77235F18D5FB08EBC — the recorded TS2367 failure stays fixed,
// and removing the literal-comparison repair restores the exact compiler failure.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const targetRelative = 'src/ux-sim/sim-world/fleet/harvest-settled-keyed-by-head.ts';
const target = resolve(root, targetRelative);

function diagnosticsFor(text: string): readonly ts.Diagnostic[] {
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const source = ts.createSourceFile(target, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const host = ts.createCompilerHost(parsed.options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => file === target ? source : original(file, ...args);
  const program = ts.createProgram([target], { ...parsed.options, noEmit: true }, host);
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
}

const ts2367 = (diagnostics: readonly ts.Diagnostic[]) => diagnostics.filter(diagnostic => diagnostic.code === 2367);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF',
  title: 'The harvest sim has no TS2367 literal comparison, and reverting its repair brings it back',
  async run(ctx) {
    const source = readFileSync(target, 'utf8');
    const repairedMarkers = [
      'const readCount = (): number => reads;',
      'if (readCount() !== 2 ||',
      'if (readCount() !== 3 ||',
    ];
    if (!repairedMarkers.every(marker => source.includes(marker))) {
      return simWorldFailure('the main source does not contain the independent literal comparison repair', targetRelative);
    }

    const mainDiagnostics = ts2367(diagnosticsFor(source));
    ctx.recorder.event('fda77235f18d5fb08ebc.main', { ts2367: mainDiagnostics.length });
    if (mainDiagnostics.length !== 0) {
      return simWorldFailure(`main still has TS2367 diagnostics: ${mainDiagnostics.map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')).join('; ')}`);
    }

    const reverted = source
      .replace('    const readCount = (): number => reads;\n', '')
      .replace('readCount() !== 2', 'reads !== 2')
      .replace('readCount() !== 3', 'reads !== 3');
    const revertedDiagnostics = ts2367(diagnosticsFor(reverted));
    ctx.recorder.event('fda77235f18d5fb08ebc.reverted', { ts2367: revertedDiagnostics.length });
    if (revertedDiagnostics.length === 0) {
      return simWorldFailure('taking out the repair did not restore TS2367', 'expected the recorded literal comparison failure');
    }
    return { ok: true };
  },
}];

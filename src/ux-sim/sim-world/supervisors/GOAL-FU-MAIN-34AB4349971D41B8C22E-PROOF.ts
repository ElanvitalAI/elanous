// GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF — the repaired summary literal stays assignable, and removing the repair fails.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/judge/GOAL-FLOOR-FOLLOWS-THE-CONTRACT.ts';
const repair = "(['legacy', 'graph'] as const).map(engine =>";
const reverted = "['legacy', 'graph'].map(engine =>";

function diagnostics(sourceText: string, options: ts.CompilerOptions, targetPath: string) {
  const host = ts.createCompilerHost(options);
  const defaultGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
    if (resolve(fileName) === targetPath) return ts.createSourceFile(fileName, sourceText, languageVersion, true);
    return defaultGetSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
  };
  const program = ts.createProgram([targetPath], options, host);
  const source = program.getSourceFile(targetPath);
  if (!source) throw new Error('source file was not loaded');
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-34AB4349971D41B8C22E-PROOF',
  title: 'The goal-floor summary literal is typed and its removed repair is red',
  async run(ctx) {
    const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('tsconfig cannot be read', ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    if (parsed.errors.length !== 0) return simWorldFailure('tsconfig cannot be parsed', parsed.errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, ' ')).join('; '));

    const source = readFileSync(join(repo, target), 'utf8');
    if (!source.includes(repair)) return simWorldFailure('the expected summary-literal repair is absent', 'repair-marker-missing');
    const current = diagnostics(source, parsed.options, resolve(repo, target));
    const withoutRepair = diagnostics(source.replace(repair, reverted), parsed.options, resolve(repo, target));
    const currentMessages = current.map(error => `TS${error.code}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
    const revertedMessages = withoutRepair.map(error => `TS${error.code}: ${ts.flattenDiagnosticMessageText(error.messageText, ' ')}`);
    ctx.recorder.event('goal-floor.typecheck', { current: currentMessages, reverted: revertedMessages });

    const failures: string[] = [];
    if (current.length !== 0) failures.push(`repaired source has diagnostics: ${currentMessages.join(' | ')}`);
    if (!withoutRepair.some(error => error.code === 2322)) failures.push(`removing the repair did not produce TS2322: ${revertedMessages.join(' | ')}`);
    if (!revertedMessages.some(message => message.includes('SimSummaryIn'))) failures.push(`removed repair did not mention SimSummaryIn: ${revertedMessages.join(' | ')}`);
    return failures.length === 0 ? { ok: true } : simWorldFailure(failures.join('\n'), 'goal-floor-summary-type-proof-failed');
  },
}];

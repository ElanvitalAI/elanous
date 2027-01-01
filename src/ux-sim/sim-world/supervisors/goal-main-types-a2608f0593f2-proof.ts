import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { join, resolve } from 'node:path';
import { simWorldScenarios as graphScenarios } from '../graph/play-shows-a-message-without-sending.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-A2608F0593F2-PROOF',
  title: 'Scenario failures satisfy the required outcome type and refuse unapproved starts',
  async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    const target = resolve(root, 'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts');
    const workspace = mkdtempSync(join(ctx.universeRoot, 'typecheck-'));
    symlinkSync(join(root, 'node_modules'), join(workspace, 'node_modules'), 'dir');
    const config = join(workspace, 'tsconfig-proof.json');
    writeFileSync(config, JSON.stringify({ extends: join(root, 'tsconfig.json'), files: [target], include: [] }));
    const checked = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['-p', config, '--noEmit', '--pretty', 'false'], { cwd: root, encoding: 'utf8', timeout: 120_000 });
    if (checked.error || checked.status !== 0) return simWorldFailure(`Expected target typecheck exit 0; got ${checked.status}: ${checked.error ?? ''} ${checked.stdout} ${checked.stderr}`, 'Target typecheck failed');

    const file = 'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts';
    const tsConfig = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
    if (tsConfig.error) return simWorldFailure(`Cannot read TypeScript config: ${ts.flattenDiagnosticMessageText(tsConfig.error.messageText, ' ')}`, 'config');
    const parsed = ts.parseJsonConfigFileContent(tsConfig.config, ts.sys, '.');
    if (parsed.errors.length) return simWorldFailure(`Cannot parse TypeScript config: ${parsed.errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; ')}`, 'config');
    const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
    const source = program.getSourceFile(file);
    if (!source) return simWorldFailure(`Missing source: ${file}`, 'source');
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    ctx.recorder.event('preview.typecheck', { file, diagnostics: diagnostics.length });
    if (diagnostics.length !== 0) return simWorldFailure(diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; '), 'type-error');

    const graph = graphScenarios[0];
    if (!graph || graph.id !== 'PLAY-SHOWS-A-MESSAGE-WITHOUT-SENDING') return simWorldFailure('Message preview scenario not found');
    const outcome = await graph.run(ctx);
    if (!outcome.ok) return outcome;
    ctx.recorder.event('target-typecheck', { exit: checked.status });
    return { ok: true };
  },
}];

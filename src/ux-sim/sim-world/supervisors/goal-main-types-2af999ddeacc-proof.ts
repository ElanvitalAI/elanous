// MAIN-TYPES-2AF999DDEACC: compile the real source and run the live triage door on a synthetic diff.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { runSelfTriage } from '../../../kit/goal-contract/self-triage.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const source = join(root, 'src/kit/goal-contract/self-triage.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-2AF999DDEACC-PROOF',
  title: 'Self-triage spawnSync types remain valid',
  async run(ctx) {
    // One source entry only, using the repository compiler options and resolved dependencies.
    // Missing configuration or source is an error, never a zero-diagnostic success.
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) throw new Error(ts.formatDiagnostics(parsed.errors, {
      getCanonicalFileName: f => f, getCurrentDirectory: () => root, getNewLine: () => '\n',
    }));
    const program = ts.createProgram([source], { ...parsed.options, noEmit: true });
    const file = program.getSourceFile(source);
    if (!file) throw new Error('self-triage source was not loaded');
    const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
    assert.deepEqual(diagnostics.map(d => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), []);

    const ledgerPath = join(ctx.universeRoot, 'receipts.jsonl');
    const result = await runSelfTriage({
      cwd: ctx.universeRoot,
      ledgerPath,
      diff: 'diff --git a/src/loops/watchdog.ts b/src/loops/watchdog.ts\n+++ b/src/loops/watchdog.ts\n+  const child = spawn(process.execPath, [entry], { detached: true });',
    });
    assert.equal(result.outcome, 'no-contract');
    assert.equal(result.predicted.some(f => f.key === 'proc-lifecycle/setsid'), true);
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { outcome: string });
    assert.equal(rows.at(-1)?.outcome, 'no-contract');
    ctx.recorder.event('self-triage-typecheck', { diagnostics: 0, outcome: result.outcome });
    return { ok: true };
  },
}];

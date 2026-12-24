import { strict as assert } from 'node:assert';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as mail } from '../mail/rx-sub-no-door-struct-card.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const source = join(root, 'src/ux-sim/sim-world/mail/rx-sub-no-door-struct-card.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-B876579D2B57-PROOF',
  title: 'Mail scene failures satisfy the scenario outcome contract',
  async run(ctx) {
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) throw new Error(ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, '\n'));
    const program = ts.createProgram([source], { ...parsed.options, noEmit: true });
    const file = program.getSourceFile(source);
    if (!file) throw new Error('Mail scenario source was not loaded');
    const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
    assert.deepEqual(diagnostics.map(d => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), []);
    const scene = mail[0];
    if (!scene) throw new Error('Mail scenario was not registered');
    const outcome = await scene.run(ctx);
    assert.deepEqual(outcome, { ok: true });
    return { ok: true };
  },
}];

import assert from 'node:assert/strict';
import ts from 'typescript';
import { readPrintDialog } from '../../../rtcu/print-dialog.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-601897C696D5-PROOF',
  title: 'Print dialog policy rows are typed',
  async run(ctx) {
    const program = ts.createProgram(['src/rtcu/print-dialog.ts', 'apps/pwa/src/policy-pack-modules.ts'], {
      noEmit: true, strict: true, skipLibCheck: true, moduleResolution: ts.ModuleResolutionKind.Bundler,
      module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, types: ['bun-types'],
    });
    const errors = ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error);
    assert.deepEqual(errors.map(d => `${d.file?.fileName}:${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), []);
    const helper = { platform: 'windows', async elements() { return [
      { role: 'window', title: 'Print', node: 0, x: 0, y: 0, w: 100, h: 100 },
      { role: 'button', title: '&Print', enabled: true, node: 1, parent: 0, x: 10, y: 10, w: 20, h: 20 },
    ]; } };
    assert.deepEqual(await readPrintDialog(helper), { title: 'Print', window: { x: 0, y: 0, width: 100, height: 100 }, button: { name: '&Print', enabled: true, rect: { x: 10, y: 10, width: 20, height: 20 } } });
    assert.deepEqual(await readPrintDialog({ platform: 'windows', async elements() { return { error: 'unavailable' }; } }), { error: 'Cannot read this window.' });
    ctx.recorder.event('print-dialog.typecheck', { errors: errors.length });
    return { ok: true };
  },
}];

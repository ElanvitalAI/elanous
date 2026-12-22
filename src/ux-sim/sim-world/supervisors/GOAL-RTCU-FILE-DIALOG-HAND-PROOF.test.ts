import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { fileDialogProof, simWorldScenarios } from './GOAL-RTCU-FILE-DIALOG-HAND-PROOF.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';

for (const os of ['macos', 'windows'] as const) {
  for (const edge of ['', 'ambiguous', 'dry-run', 'relative', 'wrong-value', 'stop', 'input-failed', 'missing-file']) {
    test(`${os} file selection: ${edge || 'selected'}`, async () => { await fileDialogProof(os, edge); });
  }
}
test('file dialog proof is discoverable in the supervisors pack', () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === 'GOAL-RTCU-FILE-DIALOG-HAND-PROOF')).toBe(true);
});

test('registered scene records exactly one selection per OS', async () => {
  const events: unknown[] = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => events.push([kind, data]) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([
    ['file-dialog.selected', { os: 'macos', selections: 1, synthetic: true }],
    ['file-dialog.selected', { os: 'windows', selections: 1, synthetic: true }],
  ]);
});

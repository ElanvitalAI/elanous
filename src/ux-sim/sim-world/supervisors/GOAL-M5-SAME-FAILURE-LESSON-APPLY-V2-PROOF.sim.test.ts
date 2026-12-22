import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { convergeEvents, gradeTreatmentRows, loadMemoryPolicy, readMemory, recall, recordMemory } from '../../../kit/immune/memory-ledger.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-M5-SAME-FAILURE-LESSON-APPLY-V2-PROOF.js';

test('same failure twice: live patrol avoids the second treatment and unchanged evidence converges', async () => {
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({ seed: 1, recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext);
  expect(result, JSON.stringify(events)).toEqual({ ok: true });
  const expected = JSON.parse(readFileSync(new URL('../../worlds/expect/supervisors/GOAL-M5-SAME-FAILURE-LESSON-APPLY-V2-PROOF.json', import.meta.url), 'utf8'));
  expect(expected.entries['supervisors/GOAL-M5-SAME-FAILURE-LESSON-APPLY-V2-PROOF'].expect).toBe('green');
});

test.each(['failure', 'undo', 'false-positive'] as const)('same timestamp: %s beats success in either delivery order', result => {
  const signature = { zone: 'queue' as const, antigen: 'lost', cause: 'unloaded', target: 'fixture' };
  const treatment = { action: 'requeue', target: 'fixture', undo: 'drop-row' };
  const at = '2026-12-21T10:00:00Z';
  const success = { signature, treatment, at, eventId: 'success', outcome: 'success' as const, simReplaySha: 'a'.repeat(40) };
  const negative = { ...success, eventId: 'negative', outcome: result };
  for (const events of [[success, negative], [negative, success]]) {
    const rows = convergeEvents(events, []);
    // Isolate the latest-outcome rule from the ratio threshold.
    expect(recall(signature, rows, { ...loadMemoryPolicy(), auto_min_success: 0 }, Date.parse(at)))
      .toMatchObject({ kind: 'hit', row: { body: { grade: 'owner-confirm' } } });
  }
});

test('graded persistence preserves new evidence and grade changes but leaves identical rows untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-idempotent-'));
  try {
    const at = '2026-12-21T10:00:00Z';
    const event = { signature: { zone: 'queue' as const, antigen: 'lost', cause: 'unloaded', target: 'fixture' },
      treatment: { action: 'requeue', target: 'fixture', undo: 'drop-row' }, at, eventId: 'one', outcome: 'success' as const, simReplaySha: 'a'.repeat(40) };
    const [row] = gradeTreatmentRows(convergeEvents([event], []), [], loadMemoryPolicy(), Date.parse(at));
    recordMemory(row!, root);
    recordMemory(row!, root);
    expect(readMemory(root)).toHaveLength(1);
    recordMemory({ ...row!, body: { ...row!.body, grade: 'owner-confirm' } }, root);
    recordMemory({ ...row!, body: { ...row!.body, eventId: 'two' } }, root);
    expect(readMemory(root)).toHaveLength(3);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

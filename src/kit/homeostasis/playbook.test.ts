import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercisePrescriptions, foldPrescription } from '../../ux-sim/sim-world/supervisors/guardian-unsupported-prescription-route.js';

function run(inputs: readonly Record<string, unknown>[], tickOk = true) {
  const root = mkdtempSync(join(tmpdir(), 'guardian-rx-'));
  try { return exercisePrescriptions(root, inputs, tickOk); }
  finally { rmSync(root, { recursive: true, force: true }); }
}

test('DSP responsive fold-backlog executes one owner tick and emits no card', () => {
  const result = run([foldPrescription]);
  expect({ ticks: result.ticks, cards: result.cards, receipts: result.receipts.map(({ executed, by }) => ({ executed, by })) })
    .toEqual({ ticks: ['dsp'], cards: [], receipts: [{ executed: true, by: 'owner-self' }] });
});

test('responsive sign routes an otherwise unsupported action to the owner tick', () => {
  const result = run([{ ...foldPrescription, action: 'wake-with-outcome' }]);
  expect(result.ticks).toEqual(['dsp']);
  expect(result.cards).toEqual([]);
  expect(result.receipts[0]).toMatchObject({ executed: true, by: 'owner-self' });
});

test('unmapped actions retain their card while restart-tick uses the existing playbook', () => {
  const result = run([
    { agent: 'dsp', action: 'wake-with-outcome', sign: 'wake' },
    { agent: 'brd', action: 'restart-tick', sign: 'acting' },
  ]);
  expect(result.ticks).toEqual(['brd']);
  expect(result.cards).toHaveLength(1);
  expect(result.cards[0]).toContain('not executed (unsupported)');
  expect(result.receipts.map(({ executed, by }) => ({ executed, by })))
    .toEqual([{ executed: false, by: 'GUARDIAN' }, { executed: true, by: 'GUARDIAN' }]);
});

test('a failed owner tick records the failure for the auditor', () => {
  const result = run([foldPrescription], false);
  expect(result.ticks).toEqual(['dsp']);
  expect(result.cards).toEqual([]);
  expect(result.receipts).toHaveLength(1);
  expect(result.receipts[0]).toMatchObject({ executed: false, by: 'owner-self', trail: ['owner tick failed'] });
  expect(result.failed).toEqual(['-:consume']);
});

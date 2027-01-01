import { describe, expect, test } from 'bun:test';
import { contractIntakeResult } from './contract-intake-result.js';

const argv = ['release', 'checklist', 'contract-intake', '--version', '0.4.27', '--cell', 'A'];
describe('contract-intake process result', () => {
  for (const reason of ['no done-when — the core claim is not written', 'no target path in the cell']) {
    test(`zero exit but ${reason}`, () => {
      expect(contractIntakeResult(argv, 0, JSON.stringify({ applied: [], failed: {}, needsContract: [{ id: 'A', reason }] }), '')).toEqual({ ok: false, out: `A@0.4.27: contract-intake: ${reason}` });
    });
  }
  test('already has a contract', () => {
    expect(contractIntakeResult(argv, 0, JSON.stringify({ applied: [], failed: {}, needsContract: [] }), '')).toEqual({ ok: false, out: 'A@0.4.27: contract-intake: not waiting for a contract any more' });
  });
  test('failed door reason is preserved', () => {
    expect(contractIntakeResult(argv, 1, JSON.stringify({ applied: [], failed: { A: 'cell-door refused' }, needsContract: [] }), '')).toEqual({ ok: false, out: 'A@0.4.27: contract-intake: cell-door refused' });
  });
  test('applied', () => {
    const json = JSON.stringify({ applied: ['A'] });
    expect(contractIntakeResult(argv, 0, json, '')).toEqual({ ok: true, out: json });
  });
});

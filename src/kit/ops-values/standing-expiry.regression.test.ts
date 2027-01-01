import { describe, expect, test } from 'bun:test';
import { applyOverlay, parseOpsRegistry, type OpsValueRow } from './index.js';

// Contract regression: a human-set ceiling must not quietly fall when its time ends.
// On origin/main an expired row without a previous row falls back to the YAML default;
// this regression requires the opposite, so the expiry policy needs reconciliation.
describe('standing operating value expiry', () => {
  test('a narrower nonzero default does not replace an expired human-set ceiling', () => {
    const registry = parseOpsRegistry({
      version: 1,
      writers: ['OP'],
      // 출처: #58734 regression fixture: an integer ceiling bounded between 0 and 100.
      keys: { 'fleet.yaml#ceiling': { type: 'int', min: 0, max: 100 } },
    });
    const row: OpsValueRow = {
      key: 'fleet.yaml#ceiling', value: 40, rev: 2, by: 'OP', why: 'temporary capacity',
      setAt: '2026-12-26T11:00:00Z', until: '2026-12-26T12:00:00Z',
      previous: {
        key: 'fleet.yaml#ceiling', value: 60, rev: 1, by: 'OP', why: 'capacity',
        setAt: '2026-12-26T10:00:00Z', until: null,
      },
    };
    // 출처: #58734 regression fixture: the temporary 40 override must restore the standing 60 after expiry.
    const result = applyOverlay(registry, 'fleet.yaml', { ceiling: 40 }, [row], Date.parse('2026-12-26T12:00:01Z'));
    // 출처: #58734 regression contract: the human-set ceiling remains 60.
    expect(result.doc).toEqual({ ceiling: 60 });
  });

  test('the temporary ceiling expires exactly at its deadline', () => {
    // Source: the same 0–100 ceiling and 40/60 temporary/standing values as the regression above.
    const registry = parseOpsRegistry({
      version: 1,
      writers: ['OP'],
      // 출처: #58734 fixture bounds for the integer ceiling.
      keys: { 'fleet.yaml#ceiling': { type: 'int', min: 0, max: 100 } },
    });
    const row: OpsValueRow = {
      key: 'fleet.yaml#ceiling', value: 40, rev: 2, by: 'OP', why: 'temporary capacity',
      setAt: '2026-12-26T11:00:00Z', until: '2026-12-26T12:00:00Z',
      previous: {
        key: 'fleet.yaml#ceiling', value: 60, rev: 1, by: 'OP', why: 'capacity',
        setAt: '2026-12-26T10:00:00Z', until: null,
      },
    };
    // 출처: #58734 boundary fixture uses a default distinct from both ledger values.
    const doc = { ceiling: 30 };
    // 출처: #58734 deadline fixture, one millisecond before expiry retains the temporary 40.
    expect(applyOverlay(registry, 'fleet.yaml', doc, [row], Date.parse('2026-12-26T11:59:59.999Z')).doc).toEqual({ ceiling: 40 });
    // 출처: #58734 deadline fixture, exactly at expiry restores the standing 60.
    expect(applyOverlay(registry, 'fleet.yaml', doc, [row], Date.parse('2026-12-26T12:00:00Z')).doc).toEqual({ ceiling: 60 });
  });
});

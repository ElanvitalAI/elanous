import { describe, expect, test } from 'bun:test';
import { FEATURE_RECOVERY_COMMANDS, invalidFeatures, mayUseFeature, missingFeatures, readFeatureTable, type FeatureRow } from './feature-access.js';

const row = (tier: string, state: string): FeatureRow => ({ id: 'example', name: { ko: '예시', en: 'Example' }, tier, state, reason: 'test' });
const free = { currentTier: () => 'free' };

describe('feature presentation policy', () => {
  test('missing entries remain open and are named by the coverage check', () => {
    expect(mayUseFeature('absent', { table: [] }).allowed).toBe(true);
    expect(missingFeatures([{ id: 'absent', name: 'Example' }], [])).toEqual([{ id: 'absent', name: 'Example' }]);
  });
  test('paid switch and hidden state are independent', () => {
    expect(mayUseFeature('example', { table: [row('paid', 'open')], paidOpen: false, plan: free }).allowed).toBe(true);
    expect(mayUseFeature('example', { table: [row('paid', 'open')], paidOpen: true, plan: free }).allowed).toBe(false);
    expect(mayUseFeature('example', { table: [row('paid', 'hidden')], paidOpen: false, plan: free }).allowed).toBe(false);
    expect(mayUseFeature('example', { table: [row('everyone', 'hidden')], company: true }).allowed).toBe(true);
  });
  test('invalid words close only their row, broken YAML leaves unknown features open', () => {
    const table = [row('wrong', 'open'), { ...row('everyone', 'open'), id: 'other' }];
    expect(mayUseFeature('example', { table }).allowed).toBe(false);
    expect(mayUseFeature('other', { table }).allowed).toBe(true);
    expect(mayUseFeature('example', { table: readFeatureTable('features: [broken') }).allowed).toBe(true);
  });
  test('studios retain their declaration', () => {
    expect(mayUseFeature('example', { table: [row('everyone', 'open')], studio: { mode: 'company' } }).allowed).toBe(false);
    expect(mayUseFeature('missing', { table: [], studio: { mode: 'company' } }).allowed).toBe(false);
  });
  test('broken recovery rows stay open while validation reports them', () => {
    for (const id of FEATURE_RECOVERY_COMMANDS) {
      const table = [{ ...row('unknown', 'open'), id }];
      expect(mayUseFeature(id, { table }).allowed).toBe(true);
      expect(invalidFeatures(table).map(item => item.id)).toEqual([id]);
    }
  });
  test('table and studio both apply', () => {
    const table = [row('company', 'open')];
    expect(mayUseFeature('example', { table, studio: { mode: 'free' } }).allowed).toBe(false);
    expect(mayUseFeature('example', { table, company: true, studio: { mode: 'company' } }).allowed).toBe(true);
  });
});

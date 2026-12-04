import { expect, test } from 'bun:test';
import policyPack from '../../graphs/policies/desktop-overview.yaml';
import { parseDesktopOverviewPolicy } from './desktop-overview';
import { pickerSupply } from './desktop-picker-supply';

const policy = parseDesktopOverviewPolicy(policyPack);
const row = (provider: string, remainingPercent: number, account = '') => ({ provider, account, subscription: { status: 'available' as const, remainingPercent } });

test('Elanous leads and is recommended; the subscription with most left is marked; a low one names what to use instead', () => {
  const items = pickerSupply([row('claude', 3), row('codex', 40, '1'), row('codex', 70, '2'), row('gemini', 55)], policy);
  expect(items.map((i) => i.id)).toEqual(['eln', 'claude', 'codex', 'agy', 'shell']);
  expect(items[0]).toMatchObject({ recommended: true, note: 'Recommended — routes each turn across your subscriptions' });
  expect(items.find((i) => i.id === 'claude')).toMatchObject({ percent: 3, low: true, note: '3% left — low, try Codex' });
  expect(items.find((i) => i.id === 'codex')).toMatchObject({ percent: 70, mostLeft: true, note: '70% left — most left' });
  expect(items.find((i) => i.id === 'agy')).toMatchObject({ percent: 55, mostLeft: false, note: '55% left' });
  expect(items.find((i) => i.id === 'shell')?.note).toBe('No subscription used');
});

test('no usage reported is said, never shown as 100%; everything low leaves no «most left»', () => {
  expect(pickerSupply(null, policy).find((i) => i.id === 'codex')).toMatchObject({ percent: null, note: 'No usage reported' });
  const allLow = pickerSupply([row('claude', 5), row('codex', 2), { provider: 'agy', subscription: { status: 'unavailable' as const } }], policy);
  expect(allLow.filter((i) => i.mostLeft)).toEqual([]);
  expect(allLow.find((i) => i.id === 'claude')?.note).toBe('5% left — low');
  expect(allLow.find((i) => i.id === 'agy')?.note).toBe('No usage reported');
});

import { expect, test } from 'bun:test';
import { capturedLayoutDifferences } from '../desktop-overview/rendered-layout-contract.js';
import { frameConditions } from '../design/design-check.js';

test('hidden targets must exist, duplicates and multiple failures yield one card per target', () => {
  const contract = { visible: ['save'], hidden: ['menu', 'tip'], minWidth: { save: 80 } };
  expect(capturedLayoutDifferences(contract, { scale: 1.5, elements: [
    { dataEl: 'tip', visible: false, width: 0 }, { dataEl: 'tip', visible: true, width: 10 },
  ] })).toEqual([
    { dataEl: 'save', detail: 'save must be visible · save width is unavailable' },
    { dataEl: 'menu', detail: 'menu is missing' },
    { dataEl: 'tip', detail: 'Multiple matches' },
  ]);
  expect(() => capturedLayoutDifferences(contract, { scale: 0, elements: [] })).toThrow('Invalid screen scale');
});

test('an unknown mockup layer cannot silently disable a condition', () => {
  expect(() => frameConditions({
    id: 'empty', title: 'Empty', stepId: null, device: 'web', width: 800, height: 600, layers: [],
  }, { kind: 'layout-contract@1', visible: ['lost'], hidden: [], minWidth: {} })).toThrow('Unknown layout layer lost');
});

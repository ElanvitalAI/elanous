import { expect, test } from 'bun:test';
import { checkRenderedLayout, checkRenderedPageLayout } from '../../../desktop-overview/rendered-layout-contract.js';

test('page measurement rejects a collapsed region and accepts the measured width', async () => {
  const contract = { visible: ['app'], hidden: [], minWidth: { app: 768 } };
  let visible = true;
  const page = { locator: (_selector: string) => ({
    count: async () => 1,
    isVisible: async () => visible,
    boundingBox: async () => ({ width: 800 }),
  }) };
  expect(await checkRenderedPageLayout(page, contract, { app: '#app' })).toEqual([]);
  visible = false;
  expect(await checkRenderedPageLayout(page, contract, { app: '#app' })).toEqual(['app must be visible', 'app width is unavailable']);
});

test('hidden targets must exist exactly once, including a visible duplicate', async () => {
  const contract = { visible: [], hidden: ['target'], minWidth: {} };
  const missing = { locator: () => ({ count: async () => 0, isVisible: async () => false, boundingBox: async () => null }) };
  expect(await checkRenderedPageLayout(missing, contract, { target: '.target' })).toEqual(['target is missing']);
  // One hidden element and one visible element must not be accepted as hidden.
  const duplicate = { locator: () => ({ count: async () => 2, isVisible: async () => true, boundingBox: async () => ({ width: 100 }) }) };
  expect(await checkRenderedPageLayout(duplicate, contract, { target: '.target' })).toEqual([
    'target must match exactly one element (found 2)', 'target is missing',
  ]);
});

test('rendered layout contract reports missing, unexpected and undersized regions', () => {
  const contract = { visible: ['browser.main', 'app'], hidden: ['knowledge', 'terminal'], minWidth: { app: 768 } };
  expect(checkRenderedLayout(contract, {
    'browser.main': { visible: false, width: 0 },
    app: { visible: true, width: 659 },
    knowledge: { visible: true, width: 100 },
    terminal: { visible: true, width: 100 },
  })).toEqual([
    'browser.main must be visible',
    'knowledge must be hidden',
    'terminal must be hidden',
    'app width 659 is below 768',
  ]);
  expect(checkRenderedLayout(contract, {
    'browser.main': { visible: true, width: 500 }, app: { visible: true, width: 768 },
    knowledge: { visible: false, width: 0 }, terminal: { visible: false, width: 0 },
  })).toEqual([]);
});

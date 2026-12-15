import { expect, test } from 'bun:test';
import { createDesignBoard, type DesignBoard } from './design-model';
import {
  browserElementToLayer, boardHasSourceMap, layerToBrowserElement, loadSplitMode, saveSplitMode, splitModeKey, type SplitModeStorage,
} from './browser-split';

function mem(): SplitModeStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v); } };
}

function board(withLinks = true): DesignBoard {
  return createDesignBoard({
    id: 'b1', projectId: 'p', title: 'T', updatedAt: '2026-12-13T00:00:00.000Z',
    themeTokens: { '--surface': '#ffffff' },
    frames: [
      { id: 'f1', title: 'One', stepId: null, device: 'web', width: 1440, height: 900, layers: [{
        id: 'root', name: 'Root', kind: 'container', tokenRefs: {},
        children: [
          { id: 'cta', name: 'CTA', kind: 'button', tokenRefs: {}, ...(withLinks ? { dataEl: 'signup.submit' } : {}) },
          { id: 'card', name: 'Card', kind: 'container', tokenRefs: {}, ...(withLinks ? { pickedFrom: { url: 'http://localhost:3000/', selector: 'main > .card:nth-of-type(2)' } } : {}) },
          { id: 'plain', name: 'Plain', kind: 'text', tokenRefs: {} },
        ],
      }] },
      { id: 'f2', title: 'Two', stepId: null, device: 'web', width: 1440, height: 900, layers: [
        { id: 'other', name: 'Other', kind: 'text', tokenRefs: {}, ...(withLinks ? { dataEl: 'other.el' } : {}) },
      ] },
    ],
  });
}

test('the view is remembered per board and survives a reopen', () => {
  const s = mem();
  expect(loadSplitMode(s, 'b1')).toBe('canvas');
  expect(saveSplitMode(s, 'b1', 'split')).toBe(true);
  expect(saveSplitMode(s, 'b2', 'browser')).toBe(true);
  expect(loadSplitMode(s, 'b1')).toBe('split');
  expect(loadSplitMode(s, 'b2')).toBe('browser');
  expect(loadSplitMode(s, 'b3')).toBe('canvas');
});

test('an unknown stored value or a throwing storage falls back to canvas only and never throws', () => {
  const s = mem();
  s.data.set(splitModeKey('b1'), 'sideways');
  expect(loadSplitMode(s, 'b1')).toBe('canvas');
  const broken: SplitModeStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('quota'); } };
  expect(loadSplitMode(broken, 'b1')).toBe('canvas');
  expect(saveSplitMode(broken, 'b1', 'split')).toBe(false);
  expect(saveSplitMode(null, 'b1', 'split')).toBe(false);
  expect(loadSplitMode(null, 'b1')).toBe('canvas');
});

test('layer → browser: data-el id and picked-from selector, with the reason when neither', () => {
  const b = board();
  expect(layerToBrowserElement(b, 'f1', 'cta')).toEqual({ ok: true, selector: '[data-el="signup.submit"]', via: 'data-el' });
  expect(layerToBrowserElement(b, 'f1', 'card')).toMatchObject({ ok: true, selector: 'main > .card:nth-of-type(2)', via: 'picked-from', url: 'http://localhost:3000/' });
  const plain = layerToBrowserElement(b, 'f1', 'plain');
  expect(plain).toMatchObject({ ok: false, code: 'layer-unlinked' });
  expect(plain.ok ? '' : plain.reason).toContain('Plain');
  expect(layerToBrowserElement(b, 'f1', 'ghost')).toMatchObject({ ok: false, code: 'layer-not-found' });
  expect(layerToBrowserElement(b, 'nope', 'cta')).toMatchObject({ ok: false, code: 'layer-not-found' });
});

test('a board with no link at all says «source map unavailable» both ways', () => {
  const b = board(false);
  expect(boardHasSourceMap(b)).toBe(false);
  const down = layerToBrowserElement(b, 'f1', 'cta');
  expect(down).toMatchObject({ ok: false, code: 'no-source-map' });
  expect(down.ok ? '' : down.reason).toMatch(/Source map unavailable/u);
  expect(browserElementToLayer(b, { dataEl: 'signup.submit' })).toMatchObject({ ok: false, code: 'no-source-map' });
});

test('browser → layer: data-el wins, then picked-from selector (and url); unmapped elements are refused', () => {
  const b = board();
  expect(browserElementToLayer(b, { dataEl: 'signup.submit', selector: 'button.x' })).toEqual({ ok: true, frameId: 'f1', layerId: 'cta', via: 'data-el' });
  expect(browserElementToLayer(b, { dataEl: 'other.el' })).toEqual({ ok: true, frameId: 'f2', layerId: 'other', via: 'data-el' });
  expect(browserElementToLayer(b, { selector: 'main > .card:nth-of-type(2)' })).toEqual({ ok: true, frameId: 'f1', layerId: 'card', via: 'picked-from' });
  expect(browserElementToLayer(b, { selector: 'main > .card:nth-of-type(2)', url: 'http://other/' })).toMatchObject({ ok: false, code: 'element-unmapped' });
  expect(browserElementToLayer(b, { selector: 'footer', dataEl: 'no.such' })).toMatchObject({ ok: false, code: 'element-unmapped' });
  expect(browserElementToLayer(b, {})).toMatchObject({ ok: false, code: 'empty-element' });
});

test('a data-el id with quotes is escaped in the selector', () => {
  const b = createDesignBoard({
    id: 'b', projectId: 'p', title: 'T', updatedAt: '2026-12-13T00:00:00.000Z', themeTokens: {},
    frames: [{ id: 'f', title: 'F', stepId: null, device: 'web', width: 10, height: 10, layers: [{ id: 'l', name: 'L', kind: 'text', tokenRefs: {}, dataEl: 'a"b' }] }],
  });
  expect(layerToBrowserElement(b, 'f', 'l')).toMatchObject({ ok: true, selector: '[data-el="a\\"b"]' });
});

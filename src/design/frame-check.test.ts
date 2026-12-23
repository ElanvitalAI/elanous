import { describe, expect, test } from 'bun:test';
import { absoluteLayerBounds, layerOverflowsFrame, checkAxis, checkFrame } from './frame-check';
import type { DesignBoard } from './design-model';

const board: DesignBoard = {
  schema: 1, id: 'board', projectId: 'project', title: 'Test', activeDevice: 'web',
  themeTokens: { '--fg': '#777777', '--bg': '#ffffff' }, components: {}, steps: [], updatedAt: '2026-01-01',
  frames: [{ id: 'one', title: 'One', stepId: null, device: 'web', width: 100, height: 100, layers: [
    { id: 'text', name: 'Text', kind: 'text', text: 'Hello', tokenRefs: { foreground: '--fg', fill: '--bg' }, bounds: { x: 0, y: 0, width: 50, height: 20 } },
    { id: 'button', name: 'Button', kind: 'button', tokenRefs: {}, bounds: { x: 90, y: 0, width: 20, height: 30 } },
  ] }],
};

describe('frame checks', () => {
  test('counts contrast, overflow and touch warnings for the selected frame', () => {
    expect(checkFrame(board, 'one')).toEqual({ frameId: 'one', contrast: { value: 1, measured: true }, overflow: { value: 1, measured: true }, touch: { value: 1, measured: true } });
  });
  test('preserves other axes when colors cannot be measured', () => {
    const result = checkFrame({ ...board, themeTokens: {} }, 'one');
    expect(result.contrast).toEqual({ value: null, measured: false });
    expect(result.overflow).toEqual({ value: 1, measured: true });
    expect(result.touch).toEqual({ value: 1, measured: true });
  });
  test('unknown frame is not a pass and thrown measurements are isolated', () => {
    expect(checkFrame(board, 'missing').touch.measured).toBe(false);
    expect(checkAxis(() => { throw new Error('failed'); })).toEqual({ value: null, measured: false });
  });
});

test('nested coordinates are accumulated, while picked page boxes stay absolute', () => {
  const nested: DesignBoard = { ...board, frames: [{ ...board.frames[0]!, layers: [
    { id: 'parent', name: 'Parent', kind: 'container', tokenRefs: {}, bounds: { x: 60, y: 10, width: 30, height: 60 }, children: [
      { id: 'inside', name: 'Inside', kind: 'container', tokenRefs: {}, bounds: { x: 10, y: 5, width: 20, height: 20 } },
      { id: 'outside', name: 'Outside', kind: 'container', tokenRefs: {}, bounds: { x: 25, y: 5, width: 20, height: 20 } },
      { id: 'picked', name: 'Picked', kind: 'container', tokenRefs: {}, pickedFrom: { url: 'about:blank', selector: 'div' }, bounds: { x: 5, y: 6, width: 10, height: 10 } },
    ] },
  ] }] };
  expect(absoluteLayerBounds(nested, 'inside')).toEqual({ value: { x: 70, y: 15, width: 20, height: 20 }, measured: true });
  expect(absoluteLayerBounds(nested, 'picked')).toEqual({ value: { x: 5, y: 6, width: 10, height: 10 }, measured: true });
  expect(layerOverflowsFrame(nested, 'inside', 'one')).toBe(false);
  expect(layerOverflowsFrame(nested, 'outside', 'one')).toBe(true);
  expect(checkFrame(nested, 'one').overflow).toEqual({ value: 1, measured: true });
  expect(absoluteLayerBounds(nested, 'missing')).toEqual({ value: null, measured: false });
});

test('missing parent bounds and cyclic trees cannot be measured', () => {
  const child = { id: 'child', name: 'Child', kind: 'container' as const, tokenRefs: {}, bounds: { x: 1, y: 2, width: 3, height: 4 } };
  const parent = { id: 'parent', name: 'Parent', kind: 'container' as const, tokenRefs: {}, children: [child] };
  const broken: DesignBoard = { ...board, frames: [{ ...board.frames[0]!, layers: [parent] }] };
  expect(absoluteLayerBounds(broken, 'child')).toEqual({ value: null, measured: false });
  const cyclic: any = { ...parent, bounds: { x: 0, y: 0, width: 10, height: 10 }, children: [] };
  cyclic.children.push(cyclic);
  expect(absoluteLayerBounds({ ...board, frames: [{ ...board.frames[0]!, layers: [cyclic] }] }, 'absent')).toEqual({ value: null, measured: false });
  expect(absoluteLayerBounds({ ...board, frames: [{ ...board.frames[0]!, layers: [cyclic] }] }, 'parent')).toEqual({ value: null, measured: false });
});

test('an empty frame has no measurements to report as passing', () => {
  const empty = { ...board, frames: [{ ...board.frames[0]!, layers: [] }] };
  expect(checkFrame(empty, 'one')).toEqual({ frameId: 'one', contrast: { value: null, measured: false }, overflow: { value: null, measured: false }, touch: { value: null, measured: false } });
});

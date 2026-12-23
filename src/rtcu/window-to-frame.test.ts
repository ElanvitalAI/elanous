import { describe, expect, test } from 'bun:test';
import { frameFromWindow, maskText } from './window-to-frame.js';
import type { ScreenView } from '../graph-runner/capability-providers/computer-use-recipe.js';

const view: ScreenView = { app: 'Orders', title: 'Orders', elements: [
  { layer: 'ax', role: 'window', name: 'Orders', box: { x: 100, y: 200, w: 800, h: 600 } },
  { layer: 'ax', role: 'text', name: 'Call 555-123-4567', box: { x: 110, y: 220, w: 120, h: 20 } },
  { layer: 'ax', role: 'edit', name: 'Password', box: { x: 120, y: 250, w: 200, h: 30 } },
  { layer: 'ax', role: 'button', name: 'Send', box: { x: 130, y: 290, w: 60, h: 30 } },
  { layer: 'ax', role: 'button', name: 'Send', box: { x: 200, y: 290, w: 60, h: 30 } },
] };

describe('window to frame', () => {
  test('masks private strings', () => {
    expect(maskText('Email a@example.com phone +1 (555) 123-4567 card 4111 1111 1111 1111 ref 123456')).toBe('Email ••• phone ••• card ••• ref •••');
  });
  test('uses window-relative boxes and keeps fields empty', () => {
    expect(frameFromWindow(view, { frameId: 'frame', name: 'Orders' })).toEqual({ frame: {
      id: 'frame', title: 'Orders', stepId: null, device: 'desktop', width: 800, height: 600, layers: [
        { id: 'frame-layer-1', name: 'Call •••', kind: 'text', text: 'Call •••', tokenRefs: {}, bounds: { x: 10, y: 20, width: 120, height: 20 } },
        { id: 'frame-layer-2', name: 'Password', kind: 'input', tokenRefs: {}, dataEl: 'frame-layer-2', bounds: { x: 20, y: 50, width: 200, height: 30 } },
        { id: 'frame-layer-3', name: 'Send', kind: 'button', text: 'Send', tokenRefs: {}, dataEl: 'frame-layer-3', bounds: { x: 30, y: 90, width: 60, height: 30 } },
        { id: 'frame-layer-4', name: 'Send', kind: 'button', text: 'Send', tokenRefs: {}, dataEl: 'frame-layer-4', bounds: { x: 100, y: 90, width: 60, height: 30 } },
      ],
    }, leftOut: 0 });
  });
  test('limits controls and fails without an origin', () => {
    const many = { ...view, elements: [view.elements[0]!, ...Array(403).fill(view.elements[3]!)] };
    expect(frameFromWindow(many, { frameId: 'f', name: 'Orders' }).leftOut).toBe(3);
    expect(frameFromWindow(many, { frameId: 'f', name: 'Orders' }).frame.layers).toHaveLength(400);
    expect(() => frameFromWindow({ ...view, elements: [] }, { frameId: 'f', name: 'Orders' })).toThrow();
  });
});

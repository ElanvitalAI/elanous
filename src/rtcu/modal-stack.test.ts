import { describe, expect, test } from 'bun:test';
import { planModalAction, selectActiveModal, type WindowObservation } from './modal-stack.js';

const windows: WindowObservation[] = [
  { id: 'base', app: 'app', approvedApp: 'app', modal: false, z: 0, bounds: [0, 0, 500, 500] },
  { id: 'first', app: 'app', approvedApp: 'app', modal: true, z: 1, bounds: [20, 20, 300, 300] },
  { id: 'second', app: 'app', approvedApp: 'app', modal: true, z: 2, bounds: [100, 100, 100, 100] },
];

describe('modal stack', () => {
  test('selects the top modal and refuses background actions', () => {
    const selection = selectActiveModal(windows);
    expect(planModalAction(selection, { x: 120, y: 120 })).toEqual({ mode: 'action', windowId: 'second', intent: { x: 120, y: 120 } });
    expect(planModalAction(selection, { x: 30, y: 30 })).toEqual({ mode: 'dry-run', reason: 'Action is outside the top modal.' });
  });
  test('malformed device observations never authorize input', () => {
    for (const invalid of [
      { ...windows[2]!, modal: 'unknown' },
      { ...windows[2]!, modal: null },
      { ...windows[2]!, bounds: null },
      { ...windows[2]!, app: 1 },
      null,
    ]) {
      const selection = selectActiveModal([invalid] as unknown as WindowObservation[]);
      expect(selection).toEqual({ kind: 'dry-run', reason: 'Screen observation is incomplete.' });
      expect(planModalAction(selection, { x: 120, y: 120 }).mode).toBe('dry-run');
    }
  });
  test('unknown and ambiguous screens do not execute', () => {
    expect(selectActiveModal([])).toEqual({ kind: 'dry-run', reason: 'Screen observation is incomplete.' });
    expect(selectActiveModal([...windows, { ...windows[1]!, id: 'tie', z: 2 }])).toEqual({ kind: 'dry-run', reason: 'The top window is ambiguous.' });
    expect(selectActiveModal([...windows, { ...windows[0]!, app: 'other', z: 3 }])).toEqual({ kind: 'dry-run', reason: 'Unexpected screen.' });
  });
});

import { expect, test } from 'bun:test';
import { compareObservedScreens, compareScreens, type ScreenObservation } from './compare-screens.js';

const base: ScreenObservation = {
  image: 'app.png',
  content: { x: 10, y: 20, width: 100, height: 100 },
  elements: [{ id: 'save', text: 'Save', box: { x: 20, y: 30, width: 20, height: 10 }, clipped: false }],
};

test('finds exactly a missing word and clipped control and marks both content images', () => {
  const windows: ScreenObservation = {
    image: 'windows.png',
    content: { x: 5, y: 15, width: 200, height: 100 },
    elements: [
      { id: 'save', text: 'Save', box: { x: 25, y: 25, width: 40, height: 10 }, clipped: true },
      { id: 'word', text: 'Open settings', box: { x: 25, y: 35, width: 100, height: 10 }, clipped: false },
    ],
  };
  const mac: ScreenObservation = {
    image: 'mac.png',
    content: { x: 10, y: 30, width: 200, height: 100 },
    elements: [
      { id: 'save', text: 'Save', box: { x: 30, y: 40, width: 40, height: 10 }, clipped: false },
      { id: 'word', text: 'Open account settings', box: { x: 30, y: 50, width: 100, height: 10 }, clipped: false },
    ],
  };
  const result = compareScreens(windows, mac, 0.2);
  expect(result.differences.map(difference => [difference.kind, difference.description])).toEqual([
    ['clipped', 'Save is clipped on Windows.'],
    ['missing', 'account is missing on Windows.'],
  ]);
  expect(result.windows.image).toBe('windows.png');
  expect(result.mac.image).toBe('mac.png');
  expect(result.windows.marks.map(mark => [mark.number, mark.estimated])).toEqual([[1, false], [2, false]]);
  expect(result.mac.marks.map(mark => [mark.number, mark.estimated])).toEqual([[1, false], [2, false]]);
});

test('ignores frame and smoothing and normalizes different content sizes', () => {
  const sameWindows: ScreenObservation = {
    ...base,
    image: 'windows-frame.png',
    content: { x: 0, y: 0, width: 200, height: 200 },
    elements: [{ id: 'save', text: 'Save', box: { x: 20, y: 20, width: 40, height: 20 }, clipped: false }],
  };
  expect(compareScreens(sameWindows, { ...base, image: 'mac-smoothed.png' }, 0.2).differences).toEqual([]);
});

test('uses a strict configured size threshold', () => {
  const larger = {
    ...base,
    elements: [{ ...base.elements![0]!, box: { x: 20, y: 30, width: 40, height: 10 } }],
  };
  expect(compareScreens(base, larger, 1).differences).toEqual([]);
  expect(compareScreens(base, larger, 0.99).differences.map(difference => difference.kind)).toEqual(['size']);
});

test('does not invent differences when an app cannot provide text boxes', () => {
  const result = compareScreens({ ...base, elements: null }, base, 0.2);
  expect(result.differences).toEqual([]);
  expect(result.notObserved).toEqual(['Windows text and controls not observed']);
  expect(compareScreens({ ...base, elements: [{ ...base.elements![0]!, clipped: null }] }, base, 0.2).notObserved)
    .toEqual(['Windows: clipping of save not observed']);
});

test('obtains both observations through the app adapters', async () => {
  const calls: string[] = [];
  const result = await compareObservedScreens({
    windows: () => { calls.push('Windows'); return base; },
    mac: async () => { calls.push('Mac'); return base; },
    sizeThreshold: 0.2, // 출처: 내부 문서 `SIMKIT`
  });
  expect(calls.sort()).toEqual(['Mac', 'Windows']);
  expect(result.differences).toEqual([]);
});

test('refuses malformed observations and never mutates inputs', () => {
  const before = JSON.stringify(base);
  expect(() => compareScreens(base, { ...base, content: { ...base.content, width: 0 } }, 0)).toThrow();
  expect(() => compareScreens(base, { ...base, elements: [base.elements![0]!, base.elements![0]!] }, 0)).toThrow('Invalid Mac element');
  expect(() => compareScreens(base, base, -1)).toThrow();
  expect(() => compareScreens(base, { ...base, elements: [{ ...base.elements![0]!, clipped: 'unknown' as never }] }, 0))
    .toThrow('Invalid Mac element');
  expect(JSON.stringify(base)).toBe(before);
});

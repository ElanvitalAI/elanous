import { expect, test } from 'bun:test';
import { heightAboveKeyboard } from './use-screen-keyboard';

test('the page shrinks to the height above an on-screen keyboard, and only then', () => {
  expect(heightAboveKeyboard({ height: 274, scale: 1 }, 702, true)).toBe(274); // iPad 11, landscape, measured 2026-12-25
  expect(heightAboveKeyboard({ height: 640, scale: 1 }, 702, true)).toBeNull(); // the small bar of a real keyboard
  expect(heightAboveKeyboard({ height: 274, scale: 2.5 }, 702, true)).toBeNull(); // pinch zoom
  expect(heightAboveKeyboard({ height: 274, scale: 1 }, 702, false)).toBeNull(); // the address bar has the keyboard
  expect(heightAboveKeyboard(null, 702, true)).toBeNull();
});

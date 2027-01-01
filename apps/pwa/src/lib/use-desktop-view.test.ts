import { expect, test } from 'bun:test';
import { isDesktopViewKey } from './use-desktop-view';

const press = (over: object) => ({ metaKey: false, ctrlKey: false, altKey: true, shiftKey: false, code: 'KeyS', key: 's', ...over });

test('⌥⌘S switches the view also where Option makes another letter of S', () => {
  expect(isDesktopViewKey(press({ metaKey: true, key: 'ß' }))).toBe(true);
  expect(isDesktopViewKey(press({ ctrlKey: true }))).toBe(true);
  expect(isDesktopViewKey(press({}))).toBe(false);
  expect(isDesktopViewKey(press({ metaKey: true, altKey: false }))).toBe(false);
  expect(isDesktopViewKey(press({ metaKey: true, shiftKey: true }))).toBe(false);
});

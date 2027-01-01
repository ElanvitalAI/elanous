import { expect, test } from 'bun:test';
import { LEFT_MENU_KEY, leftMenuWidth, loadLeftMenu, saveLeftMenu, SIDEBAR_KEY } from './left-menu';
import { saveDesktopView } from './desktop-view';

const store = () => {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
};

test('a new person starts with the menu folded, in the simple view', () => {
  const s = store();
  expect(loadLeftMenu(s)).toBe(false);
  expect(s.getItem(LEFT_MENU_KEY)).toBe('folded');
});

test('what was set before the menu was one is taken over once, then only the new choice counts', () => {
  const names = store();
  names.setItem(SIDEBAR_KEY, '1');
  expect(loadLeftMenu(names)).toBe(true);
  saveLeftMenu(names, false);
  expect(loadLeftMenu(names)).toBe(false); // the old mark is still there and says nothing any more

  const full = store();
  saveDesktopView(full, 'full'); // the full view showed the list beside the icons
  expect(loadLeftMenu(full)).toBe(true);
});

test('without storage it is folded and nothing throws', () => {
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  expect(loadLeftMenu(broken)).toBe(false);
  expect(loadLeftMenu(null)).toBe(false);
  expect(() => saveLeftMenu(broken, true)).not.toThrow();
  expect(leftMenuWidth.folded).toBeLessThan(leftMenuWidth.open);
});

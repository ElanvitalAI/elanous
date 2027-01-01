// A new person's first screen: the menu of a browser and the menu of the phone speak the person's language, all of it.
import { expect, test } from 'bun:test';
import { screenWords } from '@/lib/screen-words';
import { NAV_GROUPS, SIDEBAR_NAV_ITEMS } from './sidebar-nav-menu';

test('every name and every hint of the menu has Korean words', () => {
  const words = [...NAV_GROUPS.map((group) => group.label), ...SIDEBAR_NAV_ITEMS.flatMap((item) => [item.label, item.hint]), 'More', 'Beta', 'Quick settings', 'All settings'];
  expect(words.filter((word) => !/[가-힣]/u.test(screenWords(word, true)))).toEqual([]);
});

test('in English the menu keeps its English names', () => {
  expect(SIDEBAR_NAV_ITEMS.map((item) => screenWords(item.label, false)).join(' ')).not.toMatch(/[가-힣]/u);
  expect(screenWords('Saved things', false)).toBe('Saved');
});

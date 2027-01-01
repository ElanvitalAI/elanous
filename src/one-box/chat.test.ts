import { expect, test } from 'bun:test';
import { oneBox } from './index';
import { chatCommandSource, chatPages, chatPageSource } from './chat';

test('chat command source preserves catalog order and prefix behavior beside other sources', () => {
  const catalog = [{ name: 'history', description: 'Recent turns' }, { name: 'help', description: 'Help' }, { name: 'model', description: 'Model' }];
  expect(oneBox('h', [chatCommandSource(catalog)], 10).map(row => row.title)).toEqual(['history', 'help', 'Ask AI: h']);
  expect(oneBox('', [chatCommandSource(catalog)], 10).map(row => row.action)).toEqual(catalog.map(command => ({ type: 'command', id: `chat:${command.name}` })));
});
test('page source deduplicates saved addresses behind tabs, marks kinds, and matches locally', () => {
  const pages = chatPages({ tabs: [{ id: '1', url: 'https://open.test/', title: 'Open' }], bookmarks: [
    { url: 'https://open.test/', title: 'Duplicate' }, { url: 'https://saved.test/', title: 'Saved' }, { url: 'file:///secret', title: 'Local' }, { url: 'https://', title: 'Malformed' },
  ], history: [{ url: 'https://past.test/', title: 'Past' }], commands: [], recipes: [] });
  expect(pages.map(page => page.kind)).toEqual(['tab', 'bookmark', 'history']);
  expect(pages[0]?.tabId).toBe('1'); expect(pages[1]?.tabId).toBeUndefined();
  expect(oneBox('saved', [chatPageSource(pages)], 10)[0]?.id).toBe('bookmark:https://saved.test/');
});

test('two open tabs at one address keep their separate identities', () => {
  const pages = chatPages({ tabs: [{ id: 'a', url: 'https://same.test/', title: 'First' }, { id: 'b', url: 'https://same.test/', title: 'Second' }], bookmarks: [], history: [], commands: [], recipes: [] });
  expect(pages.map(page => page.tabId)).toEqual(['a', 'b']);
});

import { expect, test } from 'bun:test';
import { oneBox, browserSources, siteSource, paletteSource, sourceRows, nextAttentionRow, composingEnter, readOneBoxAction, type OneBoxRow } from './index';

test('site order retains address prefix, arbitrary substring, title word, bookmark preference, and deduplication', () => {
  const history = [
    { url: 'https://github.com/repo', title: 'Work', at: 1 },
    { url: 'https://example.test/', title: 'Hub handbook', at: 99 },
    { url: 'https://a.test/', title: 'Hub elsewhere', at: 2 },
    { url: 'file:///private', title: 'hub', at: 999 },
  ];
  const bookmarks = [{ url: 'https://github.com/repo', title: 'Saved hub', at: 0 }];
  expect(oneBox('hub', [siteSource(history, bookmarks)], 8).map(row => row.detail)).toEqual(['https://github.com/repo', 'https://example.test/', 'https://a.test/', '']);
  expect(oneBox('github repo', [siteSource(history, bookmarks)], 8)[0]?.action).toEqual({ type: 'navigate', url: 'https://github.com/repo' });
});

test('palette keeps menu/project/actionable-decision/utility order and cycles attention', () => {
  const source = paletteSource([{ label: 'Home', route: '/home' }], [{ id: 'a b', name: 'Atlas' }], [
    { id: 'd1', title: 'Ship?', options: [{ id: 'yes', label: 'Yes' }] },
    { id: 'd2', title: 'Publish?', options: [{ id: 'yes', label: 'Yes' }] },
    { id: 'empty', title: 'Closed', options: [] },
  ], [{ label: 'Notes', href: '/utility/notes', kind: 'utility' }]);
  const rows = oneBox('', [source], 10);
  expect(rows.map(row => row.title)).toEqual(['Home', 'Atlas', 'Ship?', 'Publish?', 'Notes']);
  expect(oneBox('utility', [source], 10).map(row => row.title)).toEqual(['Notes', 'Ask AI: utility']);
  expect(nextAttentionRow(rows, '/home/#decision-d1')?.title).toBe('Publish?');
  expect(nextAttentionRow(rows, '/home/#decision-d2')?.title).toBe('Ship?');
  expect(nextAttentionRow([], '')).toBeNull();
});

test('a new source needs no ranking or rendering branch; bounds and duplicate IDs are stable', () => {
  const row: OneBoxRow = { id: 'new', kind: 'recipe', title: 'New source', detail: 'local', action: { type: 'recipe', id: 'r' }, keywords: ['새 소스'] };
  const first = sourceRows([row]);
  const next = sourceRows([{ ...row, title: 'Duplicate' }, { ...row, id: 'second' }]);
  expect(oneBox('', [first, next], 1)).toEqual([row]);
  expect(oneBox('', [first, next], 10).map(item => item.id)).toEqual(['new', 'second']);
  expect(oneBox('새 소스', [first], 10)[0]).toEqual(row);
  for (const max of [0, -1, NaN, Infinity, 0.2]) expect(oneBox('text', [first], max)).toEqual([]);
});

test('unmatched text is plain draft action data and blank input never invents AI work', () => {
  expect(oneBox('draft me', [], 8, 'Ask AI')).toEqual([{ id: 'ask', kind: 'command', title: 'Ask AI: draft me', detail: '', action: { type: 'ask', text: 'draft me' } }]);
  expect(oneBox('   ', [], 8)).toEqual([]);
});

test('native action decoder rejects malformed objects and non-web destinations', () => {
  for (const action of [null, {}, { type: 'route', href: '/admin' }, { type: 'navigate', url: 'javascript:alert(1)' }, { type: 'command', id: 4 }, { type: 'tab', id: '' }]) expect(readOneBoxAction(action)).toBeNull();
  expect(readOneBoxAction({ type: 'tab', id: 't1', extra: 'ignored' })).toEqual({ type: 'tab', id: 't1' });
});

test('arithmetic gives finite results and never gives a row for division by zero', () => {
  for (const text of ['4/0', '0/0', '1/(1/0)', '4/(2-2)', '4/(-0)']) expect(oneBox(text, [], 8).filter(row => row.kind === 'calculation')).toEqual([]);
  expect(oneBox('4/2', [], 8)[0]?.title).toBe('2');
  expect(oneBox('2+3*4', [], 8)[0]?.title).toBe('14');
  expect(oneBox('0/4', [], 8)[0]?.title).toBe('0');
  expect(oneBox('https://example.com', [], 8).filter(row => row.kind === 'calculation')).toEqual([]);
  expect(oneBox('1+1', [], 1).map(row => row.title)).toEqual(['2']);
});

test('both IME signals consume Enter without swallowing a later ordinary Enter', () => {
  expect(composingEnter({ key: 'Enter', isComposing: true })).toBe(true);
  expect(composingEnter({ key: 'Enter', keyCode: 229 })).toBe(true);
  expect(composingEnter({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(false);
});

test('a long history leaves room for tabs and commands, and asking the AI is always last', () => {
  const sources = browserSources({
    history: Array.from({ length: 20 }, (_, i) => ({ url: `https://tax${i}.test/`, title: 'Tax', at: i })), bookmarks: [],
    tabs: [{ id: '1', title: 'Tax office', url: 'https://office.test/' }],
    commands: [{ id: 'tax', title: 'Tax report', detail: '' }, { id: 'new-tab', title: 'New Tab', detail: 'CmdOrCtrl+T', keywords: ['새 탭'] }], recipes: [],
  });
  expect(oneBox('tax', sources, 8).map(row => row.kind)).toEqual(['site', 'site', 'site', 'site', 'site', 'tab', 'command', 'command']);
  expect(oneBox('tax', sources, 8).at(-1)?.action.type).toBe('ask');
  // Letters of an address do not bring every command.
  for (const typed of ['com', 'c', 'http']) expect(oneBox(typed, sources, 8).filter(row => row.action.type === 'command')).toEqual([]);
  expect(oneBox('탭', sources, 8)[0]?.title).toBe('New Tab');
});

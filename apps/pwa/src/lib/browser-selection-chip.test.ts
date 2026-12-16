import { expect, test } from 'bun:test';
import { applyBrowserSelection, browserSelectionNote, isBrowserSelectionId } from './browser-selection-chip';
import { composeTurnText, formatLocalNote, isLocalNoteId } from './local-note-attach';

test('selection becomes one bounded, masked local-note chip', () => {
  const n = browserSelectionNote({ text: `  pick ${'x'.repeat(5000)} `, url: 'https://example.test/a', kind: 'selection' }, 7)!;
  expect(isBrowserSelectionId(n.meta.id)).toBe(true);
  expect(n.meta.filename).toContain('example.test');
  expect(n.text).toHaveLength(1014); // example.test + newline, 1,000 selection characters and an ellipsis
  expect(n.text.endsWith('…')).toBe(true);
  expect(browserSelectionNote({ text: 'password: hunter2hunter2' })!.text).not.toContain('hunter2');
});

test('empty, malformed and password input produce no chip', () => {
  for (const d of [null, {}, { text: '   ' }, { text: 5 }, { text: 'secret', kind: 'password' }]) expect(browserSelectionNote(d as never)).toBeNull();
});

test('picked element is one larger bounded chip, labelled by selector, masked', () => {
  const body = `[Picked element] https://example.test/\nselector: #login\ntext: token=abcdefgh12345\n\`\`\`html\n${'<p>'.repeat(5000)}\n\`\`\``;
  const n = browserSelectionNote({ text: body, url: 'https://example.test/', kind: 'element' }, 9)!;
  expect(n.meta.filename.startsWith('Element')).toBe(true);
  expect(n.meta.filename).toContain('#login');
  expect(n.text).toHaveLength(8014); // example.test + newline, 8,000 element characters and an ellipsis
  expect(n.text.endsWith('…')).toBe(true);
  expect(n.text).not.toContain('abcdefgh12345');
});

test('mask runs before the cut: a secret straddling the limit leaves no fragment', () => {
  const text = `${'a '.repeat(495)}sk-${'Z'.repeat(40)} tail`;
  const n = browserSelectionNote({ text, kind: 'selection' })!;
  expect(n.text).not.toMatch(/sk-|ZZZZ/);
});

test('a second selection replaces the first: exactly one chip, text map follows', () => {
  const texts = new Map<string, string>([['local-file-1', 'keep']]);
  const toMeta = (n: { meta: { id: string } }) => n.meta;
  const first = applyBrowserSelection({ text: 'one', kind: 'selection' }, [{ id: 'local-file-1' }], texts, toMeta)!;
  const second = applyBrowserSelection({ text: 'two', kind: 'element' }, first, texts, (n) => ({ id: n.meta.id }))!;
  expect(second.filter((e) => isBrowserSelectionId(e.id)).length).toBe(1);
  expect(second.length).toBe(2);
  expect([...texts.keys()].filter(isBrowserSelectionId).length).toBe(1);
  expect(texts.get('local-file-1')).toBe('keep');
  expect(applyBrowserSelection({ text: '  ' }, second, texts, toMeta)).toBeNull();
});

test('chip rides the normal send path: formatted note reaches the turn text', () => {
  const n = browserSelectionNote({ text: 'hello world', url: 'https://example.test/', kind: 'selection' })!;
  const turn = composeTurnText({ notes: [formatLocalNote(n.meta.filename, n.text)], attachLines: [], text: 'what is this?' });
  expect(turn).toContain('hello world');
  expect(turn).toContain('what is this?');
  expect(isLocalNoteId(n.meta.id)).toBe(true);
});

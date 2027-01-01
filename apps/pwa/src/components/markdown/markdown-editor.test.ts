import { describe, expect, test } from 'bun:test';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { findVaultNote, vaultFile, vaultPorts } from '@/lib/vault-markdown';
import { answered, askText, changeOf } from './ask-part';
import { blocksOf, drawnBlocks, headingsOf, liveBlocks } from './live-blocks';

const NOTE = ['---', 'tags: [a]', '---', '# One', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '> [!note] Plan', '> text', '', '```mermaid', 'graph TD', '```', '', 'end'].join('\n');
const start = () => EditorState.create({ doc: NOTE, extensions: [markdown({ base: markdownLanguage }), drawnBlocks({ ports: () => ({}), words: (text) => text })] });
const shown = (state: EditorState) => blocksOf(state).map((one) => `${one.kind}:${one.shown ? 'drawn' : 'text'}`);
const run = (state: EditorState, ...specs: TransactionSpec[]) => specs.reduce((now, spec) => now.update(spec).state, state);
const focused = (state: EditorState) => run(state, { effects: state.facet(EditorView.focusChangeEffect).map((one) => one(state, true)!).filter(Boolean) });

test('tables, callouts and diagrams are drawn; the one with the cursor shows its text, a table never does', () => {
  const state = start();
  expect(shown(state)).toEqual(['front:drawn', 'table:drawn', 'callout:drawn', 'mermaid:drawn']);
  expect(headingsOf(state).map((one) => one.text)).toEqual(['One']);
  const at = (word: string) => ({ selection: EditorSelection.cursor(NOTE.indexOf(word)) });
  expect(shown(run(state, at('text')))).toEqual(shown(state)); // nobody works in it
  const used = focused(state);
  expect(shown(run(used, at('> text')))).toEqual(['front:drawn', 'table:drawn', 'callout:text', 'mermaid:drawn']);
  expect(shown(run(used, at('graph')))[3]).toBe('mermaid:text'); expect(shown(run(used, at('| 1')))[1]).toBe('table:drawn');
});

test('while a letter is composed the drawn parts only move; the next step reads the document again', () => {
  const state = focused(start()), before = state.field(liveBlocks);
  const typed = run(state, { changes: { from: NOTE.indexOf('# One') + 2, insert: '하' }, userEvent: 'input.type.compose' });
  expect(typed.field(liveBlocks).outline).toBe(before.outline); expect(blocksOf(typed)[1]!.from).toBe(blocksOf(state)[1]!.from + 1);
  expect(headingsOf(run(typed, {})).map((one) => one.text)).toEqual(['하One']);
});

test('a note of the vault: links, pictures, and never over a changed file', async () => {
  const wrote: unknown[] = [], asked: string[] = [];
  const api = {
    notes: async (query?: string) => ({ truncated: false, notes: [{ name: 'Plan', relPath: 'Old/Plan.md' }, { name: 'Plan', relPath: 'Work/Plan.md' }, { name: 'Plan B', relPath: 'Work/Plan B.md' }].filter((one) => !query || one.name.toLowerCase().includes(query.toLowerCase())) }),
    read: async (path: string) => { asked.push(path); return path === 'pics/a.png' ? { path, mime: 'image/png', size: 1, truncated: false, bytes: 'AA==' } : path === 'long.md' ? { path, mime: 'text/markdown', size: 9, truncated: true, content: 'x', mtimeMs: 1 } : { path, mime: '', size: 0, truncated: false, error: 'gone' }; },
    writeNote: async (note: unknown) => { wrote.push(note); return wrote.length === 1 ? { error: 'mtime_conflict' } : { path: 'n.md', mtimeMs: 5 }; },
  } as never;
  expect(await findVaultNote(api, 'Work/n.md', 'plan#Part')).toBe('Work/Plan.md'); expect(await findVaultNote(api, 'n.md', 'Old/Plan')).toBe('Old/Plan.md'); expect(await findVaultNote(api, 'n.md', 'none')).toBeUndefined();
  const opened: unknown[] = [], ports = vaultPorts(api, 'Work/n.md', { open: (...to) => { opened.push(to); }, missing: (name) => { opened.push(name); } });
  ports.onWikilink!('Plan#Part'); await Bun.sleep(1); ports.onLink!('../Old/Plan.md#x'); ports.onWikilink!('none'); await Bun.sleep(1);
  expect(opened).toEqual([['Work/Plan.md', 'Part'], ['Old/Plan.md', 'x'], 'none']);
  expect(await ports.imageSrc!('pics/a.png')).toBe('data:image/png;base64,AA=='); expect(asked).toEqual(['Work/pics/a.png', 'pics/a.png']); expect(await ports.imageSrc!('../../../x.png')).toBeUndefined();
  const file = vaultFile(api, 'n.md');
  expect(await file.write('a', 3)).toEqual({ ok: false, reason: 'changed' }); expect(await file.write('a')).toEqual({ ok: true, version: 5 }); expect(wrote).toEqual([{ path: 'n.md', content: 'a', lastKnownMtime: 3 }, { path: 'n.md', content: 'a' }]);
  expect(await vaultFile(api, 'long.md').read()).toEqual({ ok: true, text: 'x', version: 1, cut: true });
});

describe('a part given to the AI', () => {
  test('the answer becomes the part and nothing around it', () => {
    expect(answered('```markdown\n- 하나\n- 둘\n```', '\n- 하나\n')).toBe('\n- 하나\n- 둘\n');
    expect(answered('<part>\n새 글\n</part>', '옛 글')).toBe('새 글');
    expect(answered('```sh\nls\n```', '```sh\nls -a\n```\n')).toBe('```sh\nls\n```\n');
  });
  test('the document around it goes along as text, the wish stands last', () => {
    const doc = '앞 문장. 고칠 문장. 뒤 문장.', said = askText(doc, 6, 12, ' 짧게 ');
    expect(said).toContain('<before>\n앞 문장. \n</before>'); expect(said.endsWith('Wish of the person: 짧게')).toBe(true);
  });
  test('the change names the lines taken out and put in', () => {
    const lines = changeOf('plan.md', 4, 'a\nb\nc', 'a\nB\nc\nd').hunks[0]!.lines.map((one) => `${one.kind}:${one.text}`);
    expect(lines).toEqual(['ctx:a', 'del:b', 'add:B', 'ctx:c', 'add:d']);
  });
});

// DESIGN-EMBEDS — files and pasted words that become documents of a board.
import { expect, test } from 'bun:test';
import { documentKind, pastedDocument, readDocuments, wordsOf } from './bring-documents';

test('a written file is known by its name or its kind; others are not documents', () => {
  expect([['a.md', ''], ['A.MARKDOWN', ''], ['a', 'text/markdown'], ['a.txt', 'text/plain'], ['a.png', 'image/png']].map(([name, type]) => documentKind({ name: name!, type: type! }))).toEqual(['markdown', 'markdown', 'markdown', null, null]);
});

test('an older Korean file and a file with its own mark are read as words', () => {
  expect(wordsOf(new Uint8Array([0xb0, 0xa1]))).toBe('가');
  expect(wordsOf(new Uint8Array([0xff, 0xfe, 0x00, 0xac]))).toContain('가');
  expect(wordsOf(new TextEncoder().encode('가'))).toBe('가');
});

test('what cannot come in is named, the others come in', async () => {
  const { kept, left } = await readDocuments([new File(['# a'], 'a.md'), new File(['x'], 'b.txt'), new File(['%PDF-1.4'], 'p.pdf'), new File(['x'.repeat(1024 * 1024 + 1)], 'c.md')]);
  expect(kept.map(({ file, ...one }) => [one, file?.size])).toEqual([[{ kind: 'markdown', name: 'a', text: '# a' }, undefined], [{ kind: 'pdf', name: 'p' }, 8]]);
  expect(left).toEqual([{ name: 'b.txt', why: 'This kind of file cannot stand on a board.' }, { name: 'c.md', why: 'This document is too large for a board.' }]);
});

test('one plain line is no document; a heading, a list or several lines are, named by their first line', () => {
  expect(pastedDocument('hello')).toBeNull();
  expect(pastedDocument('  \n ')).toBeNull();
  expect(pastedDocument('# **Plan** one\n\n- a')).toEqual({ kind: 'markdown', name: 'Plan one', text: '# **Plan** one\n\n- a\n' });
  expect(pastedDocument('- [ ] tickets')!.name).toBe('tickets');
});

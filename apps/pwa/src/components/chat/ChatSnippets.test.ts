import { describe, expect, test } from 'bun:test';
import { expandSnippet, findSnippet, validSnippetWord } from './ChatSnippets';

describe('chat snippet boundaries', () => {
  test('date, clipboard and first cursor marker do not recursively expand clipboard contents', () => {
    expect(expandSnippet('A {{date}} {{clipboard}} {{cursor}}B {{cursor}}C', new Date(2025, 0, 2), '{{date}}')).toEqual({ text: 'A 2025-01-02 {{date}} B C', cursor: 22 });
    expect(expandSnippet('', new Date(2025, 0, 2), '')).toEqual({ text: '', cursor: 0 });
    expect(expandSnippet('abc', new Date(2025, 0, 2), '')).toEqual({ text: 'abc', cursor: 3 });
  });
  test('time uses local hours and minutes while unknown tokens are preserved', () => {
    expect(expandSnippet('{{time}} {{unknown}} {{clipboard}}', new Date(2025, 0, 2, 3, 4), '{{time}}')).toEqual({ text: '03:04 {{unknown}} {{time}}', cursor: 26 });
  });
  test('shortcut is a whole word before the caret, preserves suffix and distinguishes absent from empty', () => {
    const storage = { getItem: (key: string) => key === 'elanous.chat.snippet.v1:abc' ? '' : null };
    expect(findSnippet('go abc after', 6, storage)).toEqual({ start: 3, template: '' });
    expect(findSnippet('go xabc', 7, storage)).toBeNull();
    expect(findSnippet('go abc', 3, storage)).toBeNull();
    expect(() => findSnippet('abc', 3, { getItem() { throw new Error('read failed'); } })).toThrow('read failed');
  });
  test('only short words are accepted', () => {
    expect(validSnippetWord('')).toBe(false);
    expect(validSnippetWord('한글_1')).toBe(true);
    expect(validSnippetWord('계좌.1')).toBe(true);
    expect(findSnippet('go 계좌.1', 7, { getItem: key => key.endsWith('계좌.1') ? 'account' : null })).toEqual({ start: 3, template: 'account' });
    expect(validSnippetWord('a'.repeat(40))).toBe(true);
    expect(validSnippetWord('a'.repeat(41))).toBe(false);
    expect(validSnippetWord('a b')).toBe(false);
  });
});

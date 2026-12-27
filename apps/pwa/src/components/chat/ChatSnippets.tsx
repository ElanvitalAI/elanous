'use client';

import { useState } from 'react';

const PREFIX = 'elanous.chat.snippet.v1:';
const WORD = /^[\p{L}\p{N}_-]{1,40}$/u;

/** Each shortcut is its own atomic localStorage record, rather than a shared read-modify-write list. */
export function snippetKey(word: string): string { return PREFIX + word; }
export function validSnippetWord(word: string): boolean { return WORD.test(word); }

export function ChatSnippets() {
  const [open, setOpen] = useState(false);
  const [word, setWord] = useState('');
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const save = () => {
    if (!validSnippetWord(word) || !text || text.length > 20000) {
      setStatus('Enter a short word and snippet text (up to 20,000 characters).'); return;
    }
    try {
      window.localStorage.setItem(snippetKey(word), text);
      setStatus('Saved on this browser. Type the short word in chat and press Tab.');
    } catch { setStatus('Could not save this snippet in this browser.'); }
  };
  return <div className="text-sm">
    <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="rounded border border-input px-2 py-1">Snippets</button>
    {open && <section aria-label="Save a snippet" className="space-y-2 rounded border border-input bg-background p-2">
      <label className="block">Short word <input aria-label="Short word" value={word} onChange={e => setWord(e.target.value)} className="w-full rounded border border-input bg-background p-1" /></label>
      <label className="block">Snippet text <textarea aria-label="Snippet text" value={text} onChange={e => setText(e.target.value)} className="w-full rounded border border-input bg-background p-1" /></label>
      <p>Use {'{{date}}'}, {'{{clipboard}}'} and {'{{cursor}}'} in the text.</p>
      <button type="button" onClick={save} className="rounded border border-input px-2 py-1">Save snippet</button>
      {status && <p role="status">{status}</p>}
    </section>}
  </div>;
}

/** Expand only explicit tokens, without interpreting text supplied by the clipboard. */
export function expandSnippet(template: string, date: Date, clipboard: string): { text: string; cursor: number } {
  const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  let text = '';
  let cursor: number | undefined;
  let index = 0;
  for (const match of template.matchAll(/\{\{(date|clipboard|cursor)\}\}/g)) {
    text += template.slice(index, match.index);
    if (match[1] === 'date') text += day;
    else if (match[1] === 'clipboard') text += clipboard;
    else if (cursor === undefined) cursor = text.length;
    index = match.index! + match[0].length;
  }
  text += template.slice(index);
  return { text, cursor: cursor ?? text.length };
}

export function findSnippet(input: string, caret: number, storage: Pick<Storage, 'getItem'>): { start: number; template: string } | null {
  const match = /(?:^|\s)([\p{L}\p{N}_-]{1,40})$/u.exec(input.slice(0, caret));
  if (!match) return null;
  const word = match[1]!;
  const template = storage.getItem(snippetKey(word));
  return template === null ? null : { start: caret - word.length, template };
}

/// <reference types="bun" />
import { expect, test } from 'bun:test';
import { docFile, docPorts } from './MarkdownDoc';
import { phoneScreen } from '../../../../../../src/ux-sim/sim-world/design/docs-phone-screen';

test('a look-only document never uses editable drafts or sends a write', async () => {
  const requests: string[] = [];
  const port = docFile({ lookOnly: true, fetchResponse: async (_path, init) => {
    requests.push(init?.method ?? 'GET');
    return Response.json({ ok: true, path: 'a.md', kind: 'markdown', text: 'The file.', version: 'one' });
  } }, 'a.md', () => {});
  expect(await port.read()).toEqual({ ok: true, text: 'The file.', version: 'one' });
  expect(port.draft).toBeUndefined();
  expect(await port.write('Not the file.', 'one')).toEqual({ ok: false, reason: 'not-editable' });
  expect(requests).toEqual(['GET']);
});

test('foreign Markdown picture addresses are refused without contacting the project', async () => {
  const requests: string[] = [];
  const ports = docPorts({ fetchResponse: async (path: string) => { requests.push(path); throw new Error('unexpected request'); } }, 'docs/hostile.md', () => {}, () => {}, () => {});
  for (const address of ['https://outside.invalid/tracker.png', 'http://outside.invalid/a', '//outside.invalid/a', 'data:image/svg+xml,<svg/>', 'blob:https://outside.invalid/id', 'javascript:alert(1)']) {
    expect(await ports.imageSrc!(address)).toBeUndefined();
  }
  expect(requests).toEqual([]);
  ports.close();
});

test('an approved save notifies once and a later save does not', async () => {
  const { docFile } = await import('./MarkdownDoc');
  let calls = 0, notices = 0;
  const port = docFile({ fetchResponse: async () => Response.json(++calls === 1
    ? { ok: true, version: 'b', text: 'review', movedToReview: true }
    : { ok: true, version: 'c' }) }, 'a.md', () => { notices++; });
  expect(await port.write('edit', 'a')).toMatchObject({ ok: true, text: 'review' });
  expect(await port.write('another edit', 'b')).toMatchObject({ ok: true });
  expect(notices).toBe(1);
});

test('a phone long press saves just the chosen paragraph through the document page', async () => {
  const { EditorView } = await import('@codemirror/view');
  const { default: MarkdownDoc } = await import('./MarkdownDoc');
  const screen = await phoneScreen();
  let file = 'First.\n\nWrong word.\n\nLast.\n';
  const writes: unknown[] = [];
  const original = EditorView.prototype.posAtCoords;
  EditorView.prototype.posAtCoords = () => 9;
  try {
    await screen.show(MarkdownDoc, { path: 'a.md', onDirty: () => {}, onOpen: () => {}, client: { alone: true, fetchResponse: async (_path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { text: string; version: string };
        writes.push(body);
        file = body.text;
        return Response.json({ ok: true, version: 'two' });
      }
      return Response.json({ ok: true, path: 'a.md', kind: 'markdown', text: file, version: 'one' });
    } } });
    expect(await screen.until(() => screen.all('.cm-content').length > 0)).toBe(true);
    const editor = screen.all('.cm-content')[0]!;
    const touch = (name: string, time: number) => {
      const event = new window.Event(name, { bubbles: true, cancelable: true });
      Object.defineProperties(event, { pointerType: { value: 'touch' }, clientX: { value: 10 }, clientY: { value: 10 }, timeStamp: { value: time } });
      editor.dispatchEvent(event);
    };
    touch('pointerdown', 0);
    touch('pointerup', 600);
    expect(await screen.until(() => screen.all('[data-el="phone-paragraph-edit"] textarea').length > 0)).toBe(true);
    const input = screen.all('[data-el="phone-paragraph-edit"] textarea')[0] as HTMLTextAreaElement;
    expect(input.value).toBe('Wrong word.');
    input.value = 'Right word.';
    (screen.all('[data-el="phone-paragraph-edit"] button')[0] as HTMLButtonElement).click();
    expect(await screen.until(() => writes.length > 0)).toBe(true);
    expect(file).toBe('First.\n\nRight word.\n\nLast.\n');
    expect(writes).toEqual([{ text: 'First.\n\nRight word.\n\nLast.\n', version: 'one' }]);
  } finally {
    EditorView.prototype.posAtCoords = original;
    await screen.close();
  }
});

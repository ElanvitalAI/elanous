import { expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { MAC_HIDDEN_MARKS, collectText, lookAtClipboard, lookCommand, marksCannotBeRead, readLook, type ClipboardHelper } from './hidden.js';

const mac = (row: unknown) => readLook('darwin', JSON.stringify(row));
const win = (row: unknown) => readLook('win32', JSON.stringify(row));
const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

test('macOS: a plain copy is text, each hidden mark hides it even when the helper printed the text', () => {
  expect(mac({ before: 4, after: 4, types: ['public.utf8-plain-text'], text: 'made-up' })).toEqual({ state: 'text', text: 'made-up' });
  for (const mark of MAC_HIDDEN_MARKS) {
    expect(mac({ before: 4, after: 4, types: ['public.utf8-plain-text', mark], text: 'made-up' })).toEqual({ state: 'hidden', mark });
  }
  expect(mac({ before: 4, after: 4, types: [] })).toEqual({ state: 'empty' });
});

test('macOS: a clipboard that changed while it was read, or a line of another form, is never text', () => {
  expect(mac({ before: 4, after: 5, types: ['public.utf8-plain-text'], text: 'made-up' }).state).toBe('unreadable');
  expect(mac({ before: 4, after: 4, text: 'made-up' }).state).toBe('unreadable');
  expect(mac({ before: 4, after: 4, types: 'public.utf8-plain-text', text: 'made-up' }).state).toBe('unreadable');
  expect(readLook('darwin', 'made-up').state).toBe('unreadable');
  expect(readLook('darwin', '').state).toBe('unreadable');
});

test('Windows: the named formats hide, a zero or an unreadable number hides, another number keeps', () => {
  const text64 = b64('만든 글 made-up');
  expect(win({ formats: ['UnicodeText'], numbers: {}, text64 })).toEqual({ state: 'text', text: '만든 글 made-up' });
  expect(win({ formats: ['UnicodeText', 'ExcludeClipboardContentFromMonitorProcessing'], numbers: {}, text64 }).state).toBe('hidden');
  expect(win({ formats: ['UnicodeText', 'excludeclipboardcontentfrommonitorprocessing'], numbers: {}, text64 }).state).toBe('hidden');
  expect(win({ formats: ['UnicodeText', 'Clipboard Viewer Ignore'], numbers: {}, text64 }).state).toBe('hidden');
  expect(win({ formats: ['UnicodeText', 'CanIncludeInClipboardHistory'], numbers: { CanIncludeInClipboardHistory: 0 }, text64 }).state).toBe('hidden');
  expect(win({ formats: ['UnicodeText', 'CanIncludeInClipboardHistory'], numbers: { CanIncludeInClipboardHistory: null }, text64 }).state).toBe('hidden');
  expect(win({ formats: ['UnicodeText', 'CanIncludeInClipboardHistory'], numbers: {}, text64 }).state).toBe('hidden');
  expect(win({ formats: ['UnicodeText', 'CanUploadToCloudClipboard'], numbers: { CanUploadToCloudClipboard: 0 }, text64 }).state).toBe('hidden');
  expect(win({ formats: ['UnicodeText', 'CanIncludeInClipboardHistory'], numbers: { CanIncludeInClipboardHistory: 1 }, text64 }).state).toBe('text');
  expect(win({ formats: [] })).toEqual({ state: 'empty' });
  expect(win({ numbers: {}, text64 }).state).toBe('unreadable');
});

test('Windows: a malformed helper text is unreadable, not an empty or corrupted copy', () => {
  for (const text64 of ['!!!!', 'YQ', '/w==']) {
    expect(win({ formats: ['UnicodeText'], numbers: {}, text64 })).toEqual({ state: 'unreadable', why: 'helper-form' });
  }
  expect(win({ formats: ['UnicodeText'], numbers: {}, text64: '' })).toEqual({ state: 'text', text: '' });
});

test('the helper of each system is one command that reads marks and text together', () => {
  expect(lookCommand('darwin')?.cmd).toBe('osascript');
  expect(lookCommand('darwin')?.args.join(' ')).toContain('org.nspasteboard.ConcealedType');
  expect(lookCommand('win32')?.cmd).toBe('powershell');
  expect(lookCommand('win32')?.args.join(' ')).toContain('CanIncludeInClipboardHistory');
  expect(lookCommand('linux')).toBeNull();
});

test('a helper that fails or throws gives nothing to keep and counts as «marks cannot be read»', async () => {
  const failing: ClipboardHelper = { platform: 'darwin', run: async () => ({ ok: false, out: '' }) };
  const throwing: ClipboardHelper = { platform: 'win32', run: async () => { throw new Error('no tool'); } };
  const noTool: ClipboardHelper = { platform: 'linux', wayland: true, run: async () => ({ ok: false, out: '' }) };
  for (const helper of [failing, throwing, noTool]) {
    const look = await lookAtClipboard(helper);
    expect(look.state).toBe('unreadable');
    expect(marksCannotBeRead(look)).toBe(true);
  }
  expect(marksCannotBeRead({ state: 'unreadable', why: 'changed-while-read' })).toBe(false);
  expect(marksCannotBeRead({ state: 'hidden', mark: 'org.nspasteboard.ConcealedType' })).toBe(false);
});

test('Linux: the password-manager hint hides, a list that changed around the read is never text', async () => {
  const board = { kinds: ['text/plain'], text: 'made-up' };
  let listed = 0;
  const helper: ClipboardHelper = { platform: 'linux', wayland: true, run: async (_cmd, args) => {
    if (args.includes('--list-types')) { listed += 1; return { ok: true, out: (listed > 1 ? [...board.kinds, 'x-kde-passwordManagerHint'] : board.kinds).join('\n') }; }
    return { ok: true, out: board.text };
  } };
  expect((await lookAtClipboard(helper)).state).toBe('hidden');
  const steady: ClipboardHelper = { platform: 'linux', wayland: true, run: async (_cmd, args) => ({ ok: true, out: args.includes('--list-types') ? 'text/plain' : 'made-up' }) };
  expect(await lookAtClipboard(steady)).toEqual({ state: 'text', text: 'made-up' });
});

test('a long Korean text that arrives in small pieces is put together undamaged', async () => {
  const text = '복사한 글이 조각으로 나뉘어 와도 글자가 깨지지 않습니다. '.repeat(40); // source: #65302 (long enough to cross many piece borders)
  const bytes = Buffer.from(JSON.stringify({ before: 1, after: 1, types: ['public.utf8-plain-text'], text }), 'utf8');
  const stream = new PassThrough();
  const gathered = collectText(stream);
  for (let at = 0; at < bytes.length; at += 4) stream.write(bytes.subarray(at, at + 4)); // source: #65302 (4 bytes cut a 3-byte letter at most borders)
  stream.end();
  await new Promise(resolve => stream.on('end', resolve));
  expect(readLook('darwin', gathered.text())).toEqual({ state: 'text', text });
});

test('macOS: a system that would ask the person at each look, or never allows it, is not read', () => {
  for (const access of [1, 3]) {
    const look = readLook('darwin', JSON.stringify({ before: 2, after: 2, access }));
    expect(look).toEqual({ state: 'unreadable', why: 'paste-not-allowed' });
    expect(marksCannotBeRead(look)).toBe(true);
  }
  expect(readLook('darwin', JSON.stringify({ before: 2, after: 2, access: 2, types: ['public.utf8-plain-text'], text: 'made-up' })).state).toBe('text');
});

test('the Mac helper compares the change count before it prints a text', () => {
  const script = lookCommand('darwin')!.args.at(-1)!;
  const compares = script.indexOf('out.after === before');
  const prints = script.indexOf('out.text = text');
  expect(compares).not.toBe(-1);
  expect(prints).toBeGreaterThan(compares);
  expect(script.match(/out\.text\s*=/gu)?.length).toBe(1);
});

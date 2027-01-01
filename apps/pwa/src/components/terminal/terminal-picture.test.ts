import { expect, test } from 'bun:test';
import { ATTACHMENT_MAX_BYTES } from '../../../../../src/boot/attachment-policy';
import { createTerminalPictureIntake, readPaste } from './terminal-picture';

test('refuses wrong, empty and too large files before upload and reports a failure', async () => {
  let uploads = 0; const typed: string[] = []; const status: string[] = [];
  const intake = createTerminalPictureIntake({ canType: () => true, upload: async () => { uploads++; throw new Error('offline'); }, type: (s) => typed.push(s), status: (s) => status.push(s) });
  await intake.picture(new File(['x'], 'a.txt', { type: 'text/plain' }));
  await intake.picture(new File([], 'a.png', { type: 'image/png' }));
  await intake.picture(new File([new Uint8Array(ATTACHMENT_MAX_BYTES + 1)], 'a.png', { type: 'image/png' }));
  expect(uploads).toBe(0);
  expect(status).toEqual(['Only pictures can be sent.', 'The picture is empty.', 'Picture exceeds the attachment size limit.']);
  await intake.picture(new File(['x'], 'a.png', { type: 'image/png' }));
  expect(uploads).toBe(1); expect(status.at(-1)).toContain('offline'); expect(typed).toEqual([]);
});

test('does not type after losing the terminal while uploading', async () => {
  let writable = true; let resolve!: (path: string) => void; const typed: string[] = [];
  const intake = createTerminalPictureIntake({ canType: () => writable, upload: () => new Promise((r) => { resolve = r; }), type: (s) => typed.push(s), status: () => {} });
  const pending = intake.picture(new File(['x'], 'a.png', { type: 'image/png' }));
  writable = false; resolve('/tmp/p.png'); await pending;
  expect(typed).toEqual([]);
});

const png = (name = 'image.png') => new File(['x'], name, { type: 'image/png' });
const paste = (types: string[], files: File[], text = '') => readPaste({ types, files, getData: (type) => type === 'text/plain' ? text : '<img src="a.png">' });

test('real text wins and says that a picture was left; words that only name the picture are no text', () => {
  const file = png();
  expect(paste(['Files'], [file])).toEqual({ pictures: [file], left: false });
  expect(paste(['text/html', 'Files'], [file])).toEqual({ pictures: [file], left: false });
  expect(paste(['text/plain', 'text/html', 'Files'], [file], ' \n')).toEqual({ pictures: [file], left: false });
  expect(paste(['text/plain', 'Files'], [file], 'three small words')).toEqual({ pictures: [], left: true });
  expect(paste(['text/plain'], [], 'words')).toEqual({ pictures: [], left: false });
  // Finder: the names of the chosen files, a Korean one in its decomposed form.
  const korean = png('화면.png');
  expect(paste(['text/plain', 'Files'], [korean], '화면.png'.normalize('NFD'))).toEqual({ pictures: [korean], left: false });
  expect(paste(['text/plain', 'Files'], [file, korean], 'image.png\r화면.png').pictures).toEqual([file, korean]);
  // Safari: the picture's address.
  expect(paste(['text/plain', 'text/uri-list', 'Files'], [file], 'https://example.com/a.png').pictures).toEqual([file]);
  // A copied file that is no picture types its name, as before.
  expect(paste(['text/plain', 'Files'], [new File(['x'], 'a.pdf', { type: 'application/pdf' })], 'a.pdf')).toEqual({ pictures: [], left: false });
});

test('under ssh nothing is uploaded or typed; several pictures are typed one after the other', async () => {
  const typed: string[] = []; const status: string[] = []; let away = true; let uploads = 0;
  const intake = createTerminalPictureIntake({ canType: () => true, upload: async (file) => { uploads++; return `/tmp/${file.name}`; }, type: (s) => typed.push(s), status: (s) => status.push(s), elsewhere: async () => away });
  await intake.pictures([png()]);
  expect({ typed, uploads, status }).toEqual({ typed: [], uploads: 0, status: ['A picture cannot be sent here.'] });
  away = false; await intake.pictures([png('a.png'), png('b.png')]);
  expect(typed).toEqual(["'/tmp/a.png'", " '/tmp/b.png'"]);
});

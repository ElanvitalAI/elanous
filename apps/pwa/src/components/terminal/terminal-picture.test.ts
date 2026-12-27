import { expect, test } from 'bun:test';
import { ATTACHMENT_MAX_BYTES } from '../../../../../src/boot/attachment-policy';
import { createTerminalPictureIntake, pictureFromPaste } from './terminal-picture';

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
  expect(pictureFromPaste({ types: ['text/plain', 'Files'], files: [new File(['x'], 'a.png')] })).toBeNull();
});

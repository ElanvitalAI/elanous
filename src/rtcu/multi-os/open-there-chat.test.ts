import { expect, test } from 'bun:test';
import { openThereRequest, prepareOpenThereChat, runOpenThereChat } from './open-there-chat.js';

test('chat asks for over-there approval and reads only after offline clone check', async () => {
  expect(openThereRequest('거기서 열어 봐')).toBe(true);
  const file = { path: '/tmp/invoice.pdf', filename: 'invoice.pdf' };
  expect(prepareOpenThereChat(file)).toMatchObject({ status: 'confirmation', filename: 'invoice.pdf', clone: 'offline disposable Windows clone' });
  const calls: string[] = [];
  const card = await runOpenThereChat(file, {
    clone: async () => ({ id: 'clone', name: 'Windows clone' }),
    networkOff: async () => { calls.push('network'); return true; },
    copyIn: async () => { calls.push('copy'); },
    read: async () => ({ text: 'text https://example.test', picture: null, detectedType: 'program', nameAgrees: false, links: [] }),
    restore: async () => { calls.push('restore'); return true; },
  });
  expect(card).toMatchObject({ status: 'done', restored: true, result: { detectedType: 'program', nameAgrees: false, links: ['https://example.test'] } });
  expect(calls).toEqual(['network', 'copy', 'restore']);
});

test('PNG and JPG return measured pictures only after restore', async () => {
  for (const [filename, picture] of [
    ['pixel.png', 'iVBORw0KGgo='],
    ['pixel.jpg', '/9j/'],
  ] as const) {
    const card = await runOpenThereChat({ path: `/tmp/${filename}`, filename }, {
      clone: async () => ({ id: filename, name: 'Windows clone' }),
      networkOff: async () => true,
      copyIn: async () => {},
      read: async () => ({ text: '', picture, detectedType: filename.endsWith('.png') ? 'png' : 'jpg', nameAgrees: true, links: [] }),
      restore: async () => true,
    });
    expect(card.status).toBe('done');
    expect(card.result?.picture).toBe(picture);
    expect(card.restored).toBe(true);
  }
});

test('an invalid image result is withheld', async () => {
  const card = await runOpenThereChat({ path: '/tmp/pixel.png', filename: 'pixel.png' }, {
    clone: async () => ({ id: 'clone', name: 'Windows clone' }), networkOff: async () => true,
    copyIn: async () => {}, read: async () => ({ text: '', picture: 'not-image', detectedType: 'png', nameAgrees: true, links: [] }), restore: async () => true,
  });
  expect(card.status).toBe('needs-human');
  expect(card.result).toBeUndefined();
});

test('Office attachments stay unsupported', () => {
  expect(prepareOpenThereChat({ path: '/tmp/a.docm', filename: 'a.docm' })).toMatchObject({ status: 'not-opened', clone: 'unexamined' });
});

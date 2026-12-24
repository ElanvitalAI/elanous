import { expect, test } from 'bun:test';
import { createShortcutCheck } from './computer-use-recipe-mac.js';

const signal = () => new AbortController().signal;
test('shortcut list confirms exactly one complete name and fails closed', async () => {
  const check = (output: string) => createShortcutCheck({ platform: 'darwin', list: async () => output });
  expect(await check('Other\nFixture\n')('Fixture', signal())).toBe(true);
  expect(await check('Other\n')('Fixture', signal())).toBe(false);
  expect(await check('Fixture\nFixture\n')('Fixture', signal())).toBe(false);
  expect(await check('Fixture')('Fixture', signal())).toBe(false);
  expect(await createShortcutCheck({ platform: 'linux', list: async () => 'Fixture\n' })('Fixture', signal())).toBe(false);
  expect(await createShortcutCheck({ platform: 'darwin', list: async () => { throw Error('failed'); } })('Fixture', signal())).toBe(false);
  const abort = new AbortController();
  const pending = createShortcutCheck({ platform: 'darwin', list: async () => new Promise(() => {}) })('Fixture', abort.signal);
  abort.abort();
  expect(await pending).toBe(false);
});

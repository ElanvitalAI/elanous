import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSession, deleteSession } from '../session/index.js';
import { addHeld, heldSentence, readHeld, writeHeld } from './held-messages.js';

const row = (id: string, at: number) => ({ id, at, text: id, prompt: [{ type: 'text', text: id }] });

test('the held list is on disk, in order, each message once, and goes with its conversation', () => {
  const root = mkdtempSync(join(tmpdir(), 'held-'));
  try {
    expect(readHeld(root, '../a')).toEqual([]);
    const rows = addHeld([row('late', 3)], [row('early', 1), row('late', 2)]);
    expect(rows.map((m) => [m.id, m.at])).toEqual([['early', 1], ['late', 2]]);
    writeHeld(root, '../a', rows);
    expect(readHeld(root, '../a')).toEqual(rows);
    const [file, ...more] = readdirSync(root);
    expect([more, statSync(join(root, file!)).mode & 0o777]).toEqual([[], 0o600]);
    writeFileSync(join(root, file!), '{');
    expect(() => readHeld(root, '../a')).toThrow();
    writeHeld(root, '../a', []);
    expect(readHeld(root, '../a')).toEqual([]);
    const { id } = createSession({}, root);
    writeHeld(root, id, rows);
    deleteSession(id, root);
    expect(readHeld(root, id)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a window without the list reads a sentence in the language of the message', () => {
  expect([heldSentence('hello').startsWith('Not sent yet.'), heldSentence('\uc548\ub155').startsWith('\uc544\uc9c1 ')]).toEqual([true, true]);
});

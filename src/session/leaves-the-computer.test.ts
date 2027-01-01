import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { madeIn, noteMade } from '../boot/attachment-keep.js';
import { saidWith } from '../share/shared-thing.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { forAnotherDevice, transcriptForAnotherDevice } from './leaves-the-computer.js';

const message = (content: string) => ({ role: 'user' as const, ts: '2026-01-01T00:00:00Z', content });

describe('device projection', () => {
  test('masks key-like text and keeps a file name without its contents', () => {
    const key = 'sk-' + randomUUID().replaceAll('-', '');
    const body = randomUUID();
    const result = JSON.stringify(forAnotherDevice(message(saidWith(`Hello ${key}`, [{ kind: 'file', title: 'report.txt', text: body }]))));
    expect(result).not.toContain(key);
    expect(result).toContain('report.txt');
    expect(result).not.toContain(body);
  });

  test('hides adjacent messages containing a split key', () => {
    const key = 'sk-' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    const halfway = Math.floor(key.length / 2);
    const result = JSON.stringify(transcriptForAnotherDevice([message(key.slice(0, halfway)), message(key.slice(halfway))]));
    expect(result).not.toContain(key.slice(0, halfway));
    expect(result).not.toContain(key.slice(halfway));
  });

  test('hides both fragments of a split JWT recognized only when joined', () => {
    const first = 'eyABCDEFGHIJKLMN';
    const second = '.eyOPQRSTUVWXYZabcdef.signature';
    expect(redactSecretText(first)).toBe(first);
    expect(redactSecretText(second)).toBe(second);
    expect(redactSecretText(first + second)).not.toBe(first + second);
    const result = JSON.stringify(transcriptForAnotherDevice([message(first), message(second)]));
    expect(result).not.toContain(first);
    expect(result).not.toContain(second);
  });

  test('omits tool payloads', () => {
    const payload = randomUUID();
    const result = JSON.stringify(forAnotherDevice({ role: 'tool', ts: '2026-01-01T00:00:00Z', content: payload, toolArgs: { value: payload }, toolResult: payload }));
    expect(result).not.toContain(payload);
  });

  test('an answer keeps the id of its bot, and nothing else passes in that field', () => {
    const ts = '2026-01-01T00:00:00Z', answer = (botTurnOwner: unknown) => ({ role: 'assistant', ts, content: 'At six.', botTurnOwner }) as never;
    for (const id of ['harbour', 'small-product-pm', '_default', 'Dana_2', `${'a'.repeat(32)}-12`]) {
      expect(forAnotherDevice(answer(id))).toEqual({ role: 'assistant', ts, content: 'At six.', botTurnOwner: id });
    }
    const key = 'sk-' + randomUUID().replaceAll('-', '');
    for (const other of ['', 'Harbour helper', '항구 도우미', 'harbour\n', '../keys', '/Users/made-up/notes.txt', 'a@example.com', '<b>x</b>', 'a'.repeat(41), key, `${key} harbour`, { id: 'harbour', note: 'private' }, ['harbour'], 7, null]) {
      expect(forAnotherDevice(answer(other))).toEqual({ role: 'assistant', ts, content: 'At six.' });
      expect(transcriptForAnotherDevice([answer(other)])).toEqual([{ role: 'assistant', ts, content: 'At six.' }]);
    }
    // Only on an answer: not on the words of the person, not on a tool row. And no other field comes along.
    for (const role of ['user', 'system'] as const) expect(forAnotherDevice({ role, ts, content: 'x', botTurnOwner: 'harbour' })).toEqual({ role, ts, content: 'x' });
    expect(forAnotherDevice({ role: 'tool', ts, content: 'x', botTurnOwner: 'harbour' })).toEqual({ role: 'tool', ts, content: '[masked]' });
    expect(forAnotherDevice({ ...(answer('harbour') as object), botName: 'Secret name', toolArgs: 'words' } as never)).toEqual({ role: 'assistant', ts, content: 'At six.', botTurnOwner: 'harbour' });
    // A masked answer still says whose it was.
    const half = Math.floor(key.length / 2);
    expect(transcriptForAnotherDevice([message(key.slice(0, half)), { role: 'assistant', ts, content: key.slice(half), botTurnOwner: 'harbour' }])[1]).toEqual({ role: 'assistant', ts, content: '[masked]', botTurnOwner: 'harbour' });
  });
});

test('of a picture made in this chat only its place, its maker and its size leave; every other tool record stays hidden', () => {
  const root = mkdtempSync(join(tmpdir(), 'made-here-')), shelf = join(root, 'shelf'), store = join(root, 'store'), at = (id: string, name: string) => join(store, id, name);
  try {
    const place = at('att-abc1-0001', 'cup-new.jpg'), others = at('att-abc2-0002', 'cup-new.jpg'), picture = { place, by: 'Google', width: 80, height: 48 };
    noteMade(shelf, 'chat:one', place); noteMade(shelf, 'chat:two', others);
    const made = (where: string) => madeIn(shelf, 'chat:one', where, store);
    const row = (toolName: string, more: object = {}): never => ({ role: 'tool', ts: 't', content: 'internal', toolName, toolArgs: '{"wish":"secret words"}', toolResult: JSON.stringify({ picture: { ...picture, ...more }, output: 'internal words' }) }) as never;
    expect(transcriptForAnotherDevice([row('EditPicture')], made)).toEqual([{ role: 'tool', ts: 't', content: '[masked]', toolName: 'EditPicture', toolResult: JSON.stringify({ picture }) }]);
    const hidden = [row('Read'), ...[others, at('att-abc1-0001', 'other-new.jpg'), '/Users/made-up/Documents/contract-new.jpg', `${store}/att-abc1-0001/../att-abc2-0002/cup-new.jpg`, `${store}/att-abc1-0001/../att-abc1-0001/cup-new.jpg`].map((where) => row('EditPicture', { place: where })), row('EditPicture', { by: 'x' })];
    for (const one of hidden) expect(forAnotherDevice(one, made)).toEqual({ role: 'tool', ts: 't', content: '[masked]' });
    expect(forAnotherDevice(row('EditPicture'))).toEqual({ role: 'tool', ts: 't', content: '[masked]' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

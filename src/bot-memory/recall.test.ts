import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { editBotNote, forgetBotConnection, forgetBotMemory, recallBotNotes, saveBotNote } from './recall.js';

test('an observed expiry cannot be undone by an earlier clock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-memory-'));
  try {
    await saveBotNote(root, 'bot', { id: 'ended', text: 'ended detail', source: 'chat', endsAt: '2020-01-01T00:00:00Z' });
    expect((await recallBotNotes(root, 'bot', { kind: 'chat' }, new Date('2019-12-31T23:59:59.999Z'))).notes.map(n => n.id)).toEqual(['ended']);
    expect((await recallBotNotes(root, 'bot', { kind: 'chat' }, new Date('2020-01-01T00:00:00Z'))).notes).toEqual([]);
    expect((await recallBotNotes(root, 'bot', { kind: 'chat' }, new Date('2019-01-01T00:00:00Z'))).notes).toEqual([]);
    await editBotNote(root, 'bot', 'ended', { text: 'corrected detail' });
    expect((await recallBotNotes(root, 'bot', { kind: 'chat' }, new Date('2019-01-01T00:00:00Z'))).notes).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('room consent, foreign rooms, expiration limits and invalid data fail closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-memory-'));
  try {
    await saveBotNote(root, 'bot', { id: 'shared', text: 'shared detail', source: 'chat', roomOk: true });
    await saveBotNote(root, 'bot', { id: 'foreign', text: 'room detail', source: 'room:other' });
    const before = Date.now();
    await saveBotNote(root, 'bot', { id: 'connection', text: 'calendar detail', source: 'connection:calendar', endsAt: '2099-01-01T00:00:00Z' });
    const chat = await recallBotNotes(root, 'bot', { kind: 'chat' });
    // 출처: 내부 문서 `ELANOUS-BOTS` — what came from a connection is kept 30 days at most.
    expect(Date.parse(chat.notes.find(n => n.id === 'connection')!.endsAt!)).toBeLessThanOrEqual(before + 30 * 86400000 + 1000);
    const room = await recallBotNotes(root, 'bot', { kind: 'room', roomId: 'here' });
    expect(room.notes.map(n => n.id)).toEqual(['shared']);
    expect(room.omitted).toEqual({ count: 2, reasons: { expired: 0, private: 2, unreadable: 0 } });
    expect(room.exclusions).toEqual([{ id: 'connection', reason: 'private' }, { id: 'foreign', reason: 'private' }]);
    expect(await forgetBotConnection(root, 'bot', 'calendar')).toBe(1);
    expect(await forgetBotConnection(root, 'bot', 'calendar')).toBe(0);
    await expect(saveBotNote(root, '../bad', { id: 'x', text: 'a note', source: 'chat' })).rejects.toThrow();
    await expect(saveBotNote(root, 'bot', { id: 'x', text: 'a note', source: 'bad' })).rejects.toThrow();
    const file = join(root, 'bots', 'bot', 'foreign.json');
    const data = JSON.parse(readFileSync(file, 'utf8')); delete data.source;
    writeFileSync(file, JSON.stringify(data));
    const broken = await recallBotNotes(root, 'bot', { kind: 'room', roomId: 'here' });
    expect(broken.notes.map(n => n.id)).toEqual(['shared']);
    expect(broken.omitted.reasons.unreadable).toBe(1);
    expect(await forgetBotMemory(root, 'bot')).toBe(2);
    expect((await recallBotNotes(root, 'bot', { kind: 'chat' })).omitted.count).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('connection notes never persist web addresses, including edits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-memory-'));
  try {
    await expect(saveBotNote(root, 'bot', { id: 'leak', text: 'https://calendar.example/feed.ics', source: 'connection:calendar' })).rejects.toThrow('Address refused');
    await saveBotNote(root, 'bot', { id: 'safe', text: 'Meeting at noon', source: 'connection:calendar' });
    await expect(editBotNote(root, 'bot', 'safe', { text: 'See https://calendar.example/feed.ics' })).rejects.toThrow('Address refused');
    expect((await recallBotNotes(root, 'bot', { kind: 'chat' })).notes.map(n => n.text)).toEqual(['Meeting at noon']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a note is written whole and only once, and a person can correct it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-memory-'));
  try {
    const both = await Promise.allSettled(['first', 'second'].map(text => saveBotNote(root, 'bot', { id: 'same', text, source: 'room:r1' })));
    expect(both.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(readdirSync(join(root, 'bots', 'bot'))).toEqual(['same.json']);
    expect(await editBotNote(root, 'bot', 'same', { text: 'corrected', roomOk: true })).toMatchObject({ text: 'corrected', roomOk: true, source: 'room:r1' });
    expect((await recallBotNotes(root, 'bot', { kind: 'room', roomId: 'other' })).notes.map(n => n.text)).toEqual(['corrected']);
    await expect(editBotNote(root, 'bot', 'gone', { roomOk: true })).rejects.toThrow();
    expect(readdirSync(join(root, 'bots', 'bot'))).toEqual(['same.json']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

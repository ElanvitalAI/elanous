import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clear, halfAnswerPath, read, recover, write } from './half-answer.js';
import { appendMessage, createSession, loadSession } from '../session/index.js';

const old = process.env.XDG_DATA_HOME;
const root = mkdtempSync(join(tmpdir(), 'half-answer-'));
process.env.XDG_DATA_HOME = root;
afterEach(() => { if (old === undefined) delete process.env.XDG_DATA_HOME; else process.env.XDG_DATA_HOME = old; rmSync(root, { recursive: true, force: true }); });

describe('half answer', () => {
  it('replaces the snapshot and survives two reads; broken JSON is not empty', () => {
    write('session', 'turn', { text: 'half', tools: [] });
    write('session', 'turn', { text: 'half answer', tools: [{ id: '1', name: 'cmd', state: 'completed' }] });
    expect(read('session')).toEqual(read('session'));
    expect(read('session')).toMatchObject({ kind: 'found', answer: { text: 'half answer' } });
    writeFileSync(halfAnswerPath('session'), '{broken');
    expect(read('session')).toMatchObject({ kind: 'error', message: expect.stringContaining('Could not read the half answer') });
    clear('session');
    expect(read('session')).toEqual({ kind: 'missing' });
  });

  it('recovers once even if interrupted between appending and clearing', () => {
    process.env.XDG_DATA_HOME = root;
    const session = createSession();
    write(session.id, 'turn-1', { text: 'unfinished', tools: [{ id: 't', name: 'command', state: 'completed' }] });
    expect(recover(session.id).kind).toBe('found');
    write(session.id, 'turn-1', { text: 'unfinished', tools: [] });
    expect(recover(session.id).kind).toBe('found');
    expect(loadSession(session.id)?.messages.filter(m => m.halfAnswer?.turnId === 'turn-1')).toHaveLength(1);
  });

  it('adds no half answer under the whole answer of the same turn, and keeps it when only an older turn is finished', () => {
    process.env.XDG_DATA_HOME = root;
    const say = (id: string, content: string, ts: string) => appendMessage(id, { role: 'assistant', content, ts, replyFinal: true });
    const done = createSession();
    write(done.id, 'turn-2', { startedAt: '2026-12-24T00:00:01.000Z', text: 'Let me look.The whole', tools: [] });
    say(done.id, 'The whole answer', '2026-12-24T00:00:09.000Z');
    recover(done.id);
    expect(loadSession(done.id)?.messages.map(m => m.content)).toEqual(['The whole answer']);
    expect(read(done.id).kind).toBe('missing');
    const cut = createSession();
    say(cut.id, 'An earlier answer', '2026-12-24T00:00:00.000Z');
    write(cut.id, 'turn-3', { startedAt: '2026-12-24T00:00:01.000Z', text: 'half', tools: [] });
    recover(cut.id);
    expect(loadSession(cut.id)?.messages.map(m => m.content)).toEqual(['An earlier answer', 'half']);
  });
});

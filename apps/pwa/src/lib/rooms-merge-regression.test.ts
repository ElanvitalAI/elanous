import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roomWorks, openAnswer } from './rooms-view';
import type { RoomMessageView } from './rooms-client';
import { simWorldScenarios } from '../../../../src/ux-sim/sim-world/rooms/six-ways-a-room-gives-one-answer';

test('debate retains each round alongside the combined answer', () => {
  const messages: RoomMessageView[] = [
    { id: 'q', seq: 1, at: 1, kind: 'say', from: 'human:owner', fromKind: 'human', body: 'debate', to: ['bot:a', 'bot:b'] },
    { id: 'a1', seq: 2, at: 2, kind: 'answer', from: 'bot:a', fromKind: 'agent', body: 'first', replyTo: 'q' },
    { id: 'b1', seq: 3, at: 3, kind: 'answer', from: 'bot:b', fromKind: 'agent', body: 'second', replyTo: 'q' },
    { id: 'a2', seq: 4, at: 4, kind: 'answer', from: 'bot:a', fromKind: 'agent', body: 'rebuttal', replyTo: 'q' },
    { id: 's', seq: 5, at: 5, kind: 'answer', from: 'server', fromKind: 'server', body: 'combined', replyTo: 'q', joins: ['a2', 'b1'] },
  ];
  const work = roomWorks(messages, []).get('q')!;
  expect(work.parts.map(p => p.answer?.id)).toEqual(['a1', 'b1', 'a2']);
  expect(openAnswer(work)?.id).toBe('s');
  const pending = roomWorks(messages, [{ trigger: 'q', agent: 'bot:b', state: 'working' }]).get('q')!;
  expect(openAnswer(pending)).toBeUndefined();
});

test('room synthesis runs through the real API and router', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rooms-64306-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual([
      { mode: 'success', calls: 3, synthCalls: 1, combined: 1 },
      { mode: 'failure', calls: 3, synthCalls: 1, combined: 0 },
      { mode: 'stop', calls: 3, synthCalls: 1, combined: 0 },
      { mode: 'single', calls: 1, synthCalls: 0, combined: 0 },
      { mode: 'last-fails', calls: 3, synthCalls: 1, combined: 1 },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

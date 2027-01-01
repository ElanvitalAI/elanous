import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from '../../../../../src/ux-sim/sim-world/desktop/LIVE-EYES-TALK';

test('an ambiguous nearby English request does not become a live job', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-room-unknown-'));
  const room = world(root);
  const talk = await room.press();
  try {
    const end = Date.now() + 8000;
    while (talk.view().money === null && Date.now() < end) await Bun.sleep(10);
    expect(talk.view().money).not.toBeNull();
    room.service({ type: 'session.started' });
    room.service({ type: 'session.input_transcript.delta', delta: 'John, show me the report' });
    room.service({ type: 'session.delegation.created', delegation: { id: 'nearby', target: 'client' } });
    await Bun.sleep(3000);
    expect(room.asked.length).toBe(0);
    expect(room.hand.length).toBe(0);
    expect(talk.view().job).toBeNull();
  } finally { talk.end(); rmSync(root, { recursive: true, force: true }); }
}, 10000);

test('speech addressed to another person does not become a live job', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-room-'));
  const room = world(root);
  const talk = await room.press();
  try {
    const end = Date.now() + 8000;
    while (talk.view().money === null && Date.now() < end) await Bun.sleep(10);
    expect(talk.view().money).not.toBeNull();
    room.service({ type: 'session.started' });
    room.service({ type: 'session.input_transcript.delta', delta: '민수 씨, 이 표 지워 줘' });
    room.service({ type: 'session.delegation.created', delegation: { id: 'room', target: 'client' } });
    await Bun.sleep(800);
    expect(talk.view().job).toBeNull();
    expect(room.asked.length).toBe(0);
    expect(room.hand.length).toBe(0);
    room.service({ type: 'session.output_transcript.delta', delta: '네.' });
    room.service({ type: 'session.input_transcript.delta', delta: '민수 씨, "회의록" 지워 줘' });
    room.service({ type: 'session.delegation.created', delegation: { id: 'quoted', target: 'client' } });
    await Bun.sleep(800);
    expect(talk.view().job).toBeNull();
    expect(room.asked.length).toBe(0);
    expect(room.hand.length).toBe(0);
  } finally { talk.end(); rmSync(root, { recursive: true, force: true }); }
});

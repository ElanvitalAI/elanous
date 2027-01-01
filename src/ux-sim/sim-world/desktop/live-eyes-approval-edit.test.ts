import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: the real transcript settlement timer

test('a confirmation-required job can be edited before its explicit start', async () => {
  const root = mkdtempSync(join(tmpdir(), 'approval-edit-'));
  const w = world(root);
  const talk = await w.press();
  try {
    await wait(100);
    w.service({ type: 'session.started' });
    w.service({ type: 'session.input_transcript.delta', delta: '32개 주문을 취소해 줘' });
    w.service({ type: 'session.delegation.created', delegation: { id: 'job', target: 'client' } });
    await wait(900);
    expect(talk.view().job?.state).toBe('needs-press');
    talk.editJob();
    expect(talk.view().job?.state).toBe('editing');
    expect(w.asked).toEqual([]);
    talk.startJob('31개 주문을 취소해 줘');
    await wait(100);
    expect(w.asked.map((job) => job.sentence)).toEqual(['31개 주문을 취소해 줘']);
  } finally { talk.end(); rmSync(root, { recursive: true, force: true }); }
}, 10000);

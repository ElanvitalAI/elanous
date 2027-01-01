import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK';

test('pause detaches only video until the person resumes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-pause-'));
  const w = world(root);
  const talk = await w.press();
  try {
    const deadline = Date.now() + 5000; // not-policy: test patience
    while (!w.frames() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 5)); // wait-reason: opening the fake session is asynchronous
    w.service({ type: 'session.started' });
    await Promise.resolve();
    expect(w.seeing()).not.toBeNull();
    talk.pauseSeeing(true);
    await new Promise((done) => setTimeout(done, 0)); // wait-reason: sender replacement settles asynchronously
    expect(w.seeing()).toBeNull();
    expect(w.micStopped()).toBe(0);
    expect(w.quiet).toEqual([]);
    talk.pauseSeeing(false);
    await new Promise((done) => setTimeout(done, 0)); // wait-reason: sender replacement settles asynchronously
    expect(w.seeing()).not.toBeNull();
    expect(w.micStopped()).toBe(0);
  } finally { talk.end(); rmSync(root, { recursive: true, force: true }); }
});

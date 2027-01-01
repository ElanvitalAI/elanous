import assert from 'node:assert/strict';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

// source: #64134 — test patience for asynchronous fake service startup and job scheduling.
const until = async (seen: () => boolean): Promise<void> => {
  const deadline = Date.now() + 8000;
  while (!seen()) {
    assert.ok(Date.now() < deadline, 'timed out waiting for live talk');
    // Wait for the real talk's asynchronous service and card timers.
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64134-PROOF',
  title: 'A short press keeps the work already running',
  async run(ctx) {
    const rig = world(`${ctx.universeRoot}/short-press`);
    const talk = await rig.press();
    try {
      await until(() => talk.view().money !== null);
      rig.service({ type: 'session.started' });
      rig.service({ type: 'session.input_transcript.delta', delta: 'Please summarize this page' });
      rig.service({ type: 'session.delegation.created', delegation: { id: 'first' } });
      await until(() => rig.asked.length === 1);
      assert.equal(talk.view().job?.state, 'working', 'U1 existing job entered the real agent door');
      talk.setTalkMode('hold');
      talk.holdToTalk(true);
      rig.service({ type: 'session.input_transcript.delta', delta: 'new words' });
      rig.service({ type: 'session.delegation.created', delegation: { id: 'short' } });
      // source: #64134 — a press below the 400ms threshold.
      rig.advanceVoice(100);
      talk.holdToTalk(false);
      assert.deepEqual(talk.view().job, { sentence: 'Please summarize this page', state: 'working' }, 'C1 short press preserves the existing card');
      talk.holdToTalk(true);
      // source: #64134 — a second press is also below the 400ms threshold.
      rig.advanceVoice(100);
      talk.holdToTalk(false);
      const keptCard = talk.view().job;
      rig.finish('The original answer');
      await until(() => talk.view().result === 'The original answer');
      assert.deepEqual([keptCard, talk.view().job, talk.view().result, rig.asked.length], [{ sentence: 'Please summarize this page', state: 'working' }, null, 'The original answer', 1], 'C1 repeated short presses preserve the job, its identity and its answer without starting another job');
      assert.equal(talk.view().result, 'The original answer', 'C1 existing completed response survives current()');
      assert.equal(talk.view().job, null, 'C1 original job number remains current at completion');
      assert.equal(rig.asked.length, 1, 'C1 short utterance did not start another job');
      const releasedMicrophone = rig.microphoneEnabled();
      assert.equal(releasedMicrophone, false, 'E1 release still closes the microphone');
      talk.holdToTalk(true);
      // source: #64134 — the exact minimum valid hold is 400ms.
      rig.advanceVoice(400);
      talk.holdToTalk(false);
      rig.service({ type: 'session.input_transcript.delta', delta: 'Please summarize another page' });
      rig.service({ type: 'session.delegation.created', delegation: { id: 'next' } });
      await until(() => rig.asked.length === 2);
      assert.equal(rig.asked[1]?.sentence, 'Please summarize another page', 'E1 minimum valid hold still starts the next job');
      talk.holdToTalk(true);
      // source: apps/pwa/src/lib/live-eyes/words-heard.ts — start a distinct sentence after its pause.
      rig.advanceVoice(1500);
      rig.service({ type: 'session.input_transcript.delta', delta: 'Please explain the picture' });
      rig.service({ type: 'session.delegation.created', delegation: { id: 'valid-while-working' } });
      talk.holdToTalk(false);
      await until(() => talk.view().job?.sentence === 'Please explain the picture');
      rig.finishJob(1, 'The second answer');
      await until(() => talk.view().result === 'The second answer');
      assert.equal(talk.view().job?.sentence, 'Please explain the picture', 'E1 an older completion does not erase the new valid card');
      await until(() => rig.asked.length === 3);
      assert.equal(rig.asked[2]?.sentence, 'Please explain the picture', 'E1 a valid hold during work still starts the new job');
      talk.stop();
      assert.equal(talk.view().job, null, 'E1 explicit stop still clears the running job');
      rig.finishJob(2, 'A late answer after stop');
      // Allow the stopped job's promise continuation to run before checking the result.
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(talk.view().results.some((result) => result.answer === 'A late answer after stop'), false, 'E1 explicit stop still discards the late answer');
      talk.holdToTalk(true);
      // source: #64134 — short hold while no job is running retains its prior cancellation behavior.
      rig.advanceVoice(100);
      talk.holdToTalk(false);
      assert.deepEqual(
        [releasedMicrophone, rig.asked.map((job) => job.sentence), talk.view().job, talk.view().result, talk.view().results.some((result) => result.answer === 'A late answer after stop')],
        [false, ['Please summarize this page', 'Please summarize another page', 'Please explain the picture'], null, null, false],
        'E1 release, boundary hold, concurrent valid hold, stop and idle short hold retain their results',
      );
      ctx.recorder.step('short-press-keeps-running-work');
      return { ok: true };
    } finally { talk.end(); }
  },
}];
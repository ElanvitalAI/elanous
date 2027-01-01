// The shipped talk waits for quiet, including a minute of made-up speech and a failure among completions.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { world } from './LIVE-EYES-TALK.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: exercise the actual microphone sampling and pause
const until = async (name: string, check: () => boolean) => {
  const deadline = Date.now() + 8000; // not-policy: test patience
  while (!check()) { assert.ok(Date.now() < deadline, `expected ${name}; observed timeout`); await sleep(20); }
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-WAITS-FOR-A-PAUSE', title: 'A finished job waits for quiet',
  async run(ctx) {
    const root = join(ctx.universeRoot, `pause-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const w = world(root); const talk = await w.press();
    const notices = () => w.fromPage.filter((x) => /^(The agent answers:|The agent has finished |The agent could not finish )/.test(String(x.content)));
    try {
      await until('the session', () => talk.view().money !== null);
      w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: 'make a table' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'one', target: 'client' } });
      await until('the job to start', () => w.asked.length === 1);
      w.levels.person = 0.2; await sleep(200);
      assert.equal(talk.view().job?.state, 'working', 'C1 expected the job to be working before completion');
      w.finish('A table is ready');
      await Promise.resolve(); await Promise.resolve(); // wait-reason: let the agent promise and its catch continuation settle, without a timer or another event-loop turn
      assert.deepEqual([w.levels.person, talk.view().results.at(-1)?.answer, notices().length], [0.2, 'A table is ready', 0], 'C1 expected the result on its card in the completion microtasks, without a notice during speech');
      await sleep(700);
      assert.deepEqual([talk.view().result, notices().length], ['A table is ready', 0], `C1 expected the result on the card and no notice while person speaks; observed ${JSON.stringify([talk.view().result, notices().length])}`);
      w.levels.person = 0; w.levels.answer = 0.2; await sleep(700);
      assert.equal(notices().length, 0, `C1 expected no notice while assistant speaks; observed ${notices().length}`);
      w.levels.answer = 0;
      await until('one notice after quiet', () => notices().length === 1);
      assert.equal(notices()[0]?.content, 'The agent answers: A table is ready', 'C1 expected the completed result after the pause');
      for (const [index, sentence] of ['make a chart', 'make a list', 'make a note'].entries()) {
        w.service({ type: 'session.input_transcript.delta', delta: sentence });
        w.service({ type: 'session.delegation.created', delegation: { id: `multi-${index}`, target: 'client' } });
        await until(`job ${index} on card`, () => talk.view().job?.state === 'heard' && talk.view().job?.sentence === sentence);
        talk.startJob();
        await until(`job ${index} starts`, () => w.asked.length === index + 2);
      }
      w.levels.person = 0.2; await sleep(200);
      const speakingAt = w.voiceNow(), endedAt: number[] = [];
      let cardsAt = 0;
      for (let second = 1; second <= 70; second++) { // not-policy: ten seconds before completion and one minute after it
        w.advanceVoice(1000); await sleep(50); // wait-reason: let the real microphone sampler observe each fake second
        assert.equal(notices().length, 1, `E1 expected no forced notice at second ${second}; observed ${notices().length - 1}`);
        if (second === 10) {
          for (const [index, answer] of [[1, 'Chart ready'], [2, 'List ready'], [3, 'Note ready']] as const) {
            endedAt.push(w.voiceNow()); w.finishJob(index, answer);
          }
          await Promise.resolve(); await Promise.resolve(); // wait-reason: settle the completion microtasks before observing the cards
          cardsAt = w.voiceNow();
          assert.deepEqual(talk.view().results.map((r) => [r.sentence, r.answer]), [['make a table', 'A table is ready'], ['make a chart', 'Chart ready'], ['make a list', 'List ready'], ['make a note', 'Note ready']], 'C2 expected each completed job on its own card immediately');
          assert.equal(notices().length, 1, `C2 expected no new notice while speaking; observed ${notices().length - 1}`);
        }
        if (second === 20) {
          assert.deepEqual([w.levels.person, w.voiceNow() - speakingAt >= 20_000, endedAt.map((at) => at - speakingAt >= 10_000 && at - speakingAt < 20_000), cardsAt - speakingAt >= 10_000 && cardsAt - speakingAt < 20_000, notices().length, talk.view().results.slice(-3).map((r) => r.answer)], [0.2, true, [true, true, true], true, 1, ['Chart ready', 'List ready', 'Note ready']], 'U1 expected three jobs to end between seconds 10 and 20 of continuous speech without a notice');
        }
      }
      assert.deepEqual([w.levels.person, w.voiceNow() - endedAt[2]! >= 60_000, notices().length, talk.view().results.slice(-3).map((r) => r.answer)], [0.2, true, 1, ['Chart ready', 'List ready', 'Note ready']], 'E1 expected the news on the cards without a forced notice for one minute');
      w.levels.person = 0;
      await until('completion notice', () => notices().length >= 2);
      assert.equal(notices().length, 2, `C2 expected one combined notice; observed ${notices().length - 1}`);
      assert.equal(notices()[1]?.content, 'The agent has finished 3 jobs; their results are on the cards.', 'C2 expected one sentence for three jobs');
      await sleep(600);
      assert.equal(notices().length, 2, `C2 expected one combined notice; observed ${notices().length - 1}`);
      for (const [index, sentence] of ['make a report', 'make a summary'].entries()) {
        w.service({ type: 'session.input_transcript.delta', delta: sentence });
        w.service({ type: 'session.delegation.created', delegation: { id: `mixed-${index}`, target: 'client' } });
        await until(`mixed job ${index} on card`, () => talk.view().job?.state === 'heard' && talk.view().job?.sentence === sentence);
        talk.startJob();
        await until(`mixed job ${index} starts`, () => w.asked.length === index + 5);
      }
      w.levels.person = 0.2; await sleep(200);
      w.finishJob(4, 'Report ready'); w.failJob(5);
      await until('both mixed results', () => talk.view().results.length === 6);
      assert.equal(notices().length, 2, `E2 expected no mixed notice while speaking; observed ${notices().length - 2}`);
      w.levels.person = 0;
      await until('mixed notice', () => notices().length >= 3);
      assert.equal(notices()[2]?.content, 'The agent could not finish 1 job; 1 other job finished and its result is on the cards.', 'E2 expected the failed job before finished jobs in one notice');
      await sleep(600);
      assert.equal(notices().length, 3, `E2 expected one mixed notice; observed ${notices().length - 2}`);
      ctx.recorder.event('desktop.live-eyes-waits-for-a-pause', { seed: ctx.seed });
      return { ok: true };
    } finally { talk.end(); }
  },
}];

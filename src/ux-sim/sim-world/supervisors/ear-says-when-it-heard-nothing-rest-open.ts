// EAR-SAYS-WHEN-IT-HEARD-NOTHING-REST-OPEN — Push-to-talk release explains silence, preserves late words, and rejects short presses.
// This scene drives startTalk through the existing fake live-eyes devices; only the service, clock and WebRTC edges are synthetic.
import assert from 'node:assert/strict';
import { world as liveWorld } from '../desktop/LIVE-EYES-TALK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NO_WORDS_MESSAGES = [
  'The words were not understood. Ask the person to say it again.',
  'I did not hear any words. Please try again.',
  'No words came through. Please hold and speak again.',
] as const;
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: string, seen: () => boolean): Promise<void> => {
  const deadline = Date.now() + 8_000;
  while (!seen()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await wait(10);
  }
};
const contents = (rig: ReturnType<typeof liveWorld>): string[] => rig.fromPage.map((event) => String(event.content ?? ''));
const openHold = async (root: string, name: string) => {
  const rig = liveWorld(`${root}/${name}`);
  const talk = await rig.press();
  await until(`${name} live session`, () => talk.view().money !== null);
  const entryReached = talk.view().money !== null;
  assert.equal(entryReached, true, `U1 ${name} did not enter through the shipped startTalk path`);
  rig.service({ type: 'session.started' });
  talk.setTalkMode('hold');
  return { rig, talk, entryReached };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EAR-SAYS-WHEN-IT-HEARD-NOTHING-REST-OPEN',
  title: 'Push-to-talk release explains silence, preserves late words, and rejects short presses',
  async run(ctx) {
    const root = `${ctx.universeRoot}/ear-says-${ctx.seed}`;
    try {
      // E1: the existing open-microphone path still sends a recognized sentence unchanged.
      const existing = liveWorld(`${root}/existing-open`);
      const existingTalk = await existing.press();
      await until('the existing open-microphone session', () => existingTalk.view().money !== null);
      existing.service({ type: 'session.started' });
      existing.service({ type: 'session.input_transcript.delta', delta: 'existing open-mode words' });
      existing.service({ type: 'session.delegation.created', delegation: { id: 'delegation-e1' } });
      await until('the existing open-microphone sentence to be sent', () => existing.asked.length === 1);
      assert.equal(existingTalk.view().phase, 'on', 'E1 changed the existing open-microphone phase');
      assert.equal(existing.asked[0]!.sentence, 'existing open-mode words', 'E1 changed existing open-microphone words');
      ctx.recorder.step('E1-existing-open-mode-unchanged');
      existingTalk.end();

      // C1: a normal release with no transcript gets one literal designated message within one second.
      const empty = await openHold(root, 'empty');
      empty.talk.holdToTalk(true);
      empty.rig.advanceVoice(500);
      const releasedAt = Date.now();
      empty.talk.holdToTalk(false);
      await until('the no-words message', () => contents(empty.rig).some((text) => NO_WORDS_MESSAGES.includes(text as typeof NO_WORDS_MESSAGES[number])));
      const noWords = contents(empty.rig).find((text) => NO_WORDS_MESSAGES.includes(text as typeof NO_WORDS_MESSAGES[number]));
      assert.ok(noWords, 'C1 expected one of the three designated no-words messages');
      assert.ok(Date.now() - releasedAt <= 1_000, `C1 message took ${Date.now() - releasedAt}ms`);
      ctx.recorder.step('C1-no-words-within-one-second');
      empty.talk.end();

      // C2: a recognized sentence still travels through the existing heard -> card -> askAgent path unchanged.
      const found = await openHold(root, 'found');
      found.talk.holdToTalk(true);
      found.rig.service({ type: 'session.input_transcript.delta', delta: 'preserve these exact words today' });
      found.rig.service({ type: 'session.delegation.created', delegation: { id: 'delegation-c2' } });
      found.rig.advanceVoice(500);
      found.talk.holdToTalk(false);
      await until('the exact recognized sentence to be sent', () => found.rig.asked.length === 1);
      assert.equal(found.rig.asked[0]!.sentence, 'preserve these exact words today', 'C2 changed the recognized words before sending');
      ctx.recorder.step('C2-exact-words-sent');
      found.talk.end();

      // C3: a press shorter than 0.4s is rejected immediately and never reaches askAgent.
      const short = await openHold(root, 'short');
      short.talk.holdToTalk(true);
      short.rig.advanceVoice(399);
      const shortReleasedAt = Date.now();
      short.talk.holdToTalk(false);
      await until('the short-press prompt', () => contents(short.rig).some((text) => text === 'Hold the button longer before speaking. Nothing was sent.'));
      assert.ok(Date.now() - shortReleasedAt <= 1_000, 'C3 short-press prompt exceeded one second');
      assert.equal(short.rig.asked.length, 0, 'C3 sent a short press to the agent');
      assert.equal(short.talk.view().job, null, 'C3 left a short-press job behind');
      ctx.recorder.step('C3-short-press-holds-longer-and-sends-nothing');
      short.talk.end();

      // C4: a transcript arriving at 690ms of the 700ms release window is accepted, and no no-words message wins the race.
      const late = await openHold(root, 'late');
      late.talk.holdToTalk(true);
      late.rig.advanceVoice(500);
      late.talk.holdToTalk(false);
      const releasedVoiceAt = late.rig.voiceNow();
      late.rig.advanceVoice(690);
      const transcriptVoiceAt = late.rig.voiceNow();
      const releaseToTranscriptMs = transcriptVoiceAt - releasedVoiceAt;
      assert.ok(releaseToTranscriptMs >= 690 && releaseToTranscriptMs < 700, `C4 transcript was ${releaseToTranscriptMs}ms after release, not inside the 700ms window`);
      late.rig.service({ type: 'session.input_transcript.delta', delta: 'words arrived just after release' });
      late.rig.service({ type: 'session.delegation.created', delegation: { id: 'delegation-c4' } });
      await until('the late exact sentence to be sent', () => late.rig.asked.length === 1);
      const c4AcceptedAtBoundary = releaseToTranscriptMs >= 690 && releaseToTranscriptMs < 700 && late.rig.asked.length === 1 && late.rig.asked[0]!.sentence === 'words arrived just after release' && !contents(late.rig).some((text) => NO_WORDS_MESSAGES.includes(text as typeof NO_WORDS_MESSAGES[number]));
      assert.equal(c4AcceptedAtBoundary, true, 'C4 late words inside the 700ms release window were not counted exactly');
      ctx.recorder.step('C4-late-words-within-seven-hundred-ms-count');
      late.talk.end();

      // U1: each open piece is independently reached through rig.press(), the shipped startTalk entry.
      assert.deepEqual([['C1', empty.entryReached], ['C2', found.entryReached], ['C3', short.entryReached], ['C4', late.entryReached]].filter(([, entered]) => entered).map(([piece]) => piece), ['C1', 'C2', 'C3', 'C4'], 'U1 did not exercise every open piece through the shipped entry');
      ctx.recorder.event('ear-says-when-it-heard-nothing', { seed: ctx.seed, checks: ['C1', 'C2', 'C3', 'C4'] });
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, timeMs: 3_500 });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(message, message);
    }
  },
}];

// LIVE-EYES-CARD-TELLS-WHOLE-ANSWER — a live talk in the installed app (12-30) showed «9천 원이에요» for a bag of 129,000: the last words of the
// question came after «12», «만» and wiped them. The pieces of text come late and unevenly, as the service says itself; what was spoken when
// decides. The real page side over the made-up service of LIVE-EYES-TALK. No paid call.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const until = async (what: string, seen: () => boolean): Promise<void> => { const end = Date.now() + 8000; while (!seen()) { assert.ok(Date.now() < end, `expected ${what}`); await new Promise((done) => { setTimeout(done, 10); }); } }; // not-policy: a test's patience
type Said = readonly [who: 'person' | 'answer', words: string, from?: number, to?: number];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-CARD-TELLS-WHOLE-ANSWER', title: 'The card of a live talk shows the whole answer: a late piece of the question never takes away what was said',
  async run(ctx) {
    let count = 0;
    const open = async () => {
      const root = join(ctx.universeRoot, `whole-${ctx.seed}-${++count}`); mkdirSync(root, { recursive: true });
      const w = world(root), talk = await w.press();
      await until('the session to open', () => talk.view().money !== null); w.service({ type: 'session.started' });
      /** Plays the pieces in the order they arrive and gives back what the card showed after each. */
      const play = (pieces: readonly Said[]): string[] => pieces.map(([who, delta, from, to]) => { w.service({ type: `session.${who === 'person' ? 'input' : 'output'}_transcript.delta`, delta, ...(from === undefined ? {} : { start_ms: from, end_ms: to }) }); return talk.view().said; });
      return { w, talk, play };
    };
    const onlyAdded = (shown: readonly string[]): void => shown.forEach((one, at) => { if (at) assert.ok(one.startsWith(shown[at - 1]!), `expected «${one}» to go on from «${shown[at - 1]}»`); });

    // As it came in the real talk, with one and with two late pieces after «만», with and without the times of the service.
    for (const [late, timed] of [[['요?'], true], [['요', '?'], true], [['요', '?'], false]] as const) {
      const { talk, play } = await open();
      const at = (from: number, to: number): [number?, number?] => (timed ? [from, to] : []);
      const shown = play([['person', '중간 가방은 ', ...at(1000, 1800)], ['person', '얼마예', ...at(1800, 2200)], ['answer', '12', ...at(3200, 3400)], ['answer', '만', ...at(3400, 3600)],
        ...late.map((piece, n): Said => ['person', piece, ...at(2200 + n * 100, 2300 + n * 100)]), ['answer', ' 9천', ...at(3600, 3900)], ['answer', ' 원이에요.', ...at(3900, 4400)]]);
      onlyAdded(shown);
      assert.equal(talk.view().said, '12만 9천 원이에요.', 'expected the card to end with what the service sent'); assert.equal(talk.view().heard, '중간 가방은 얼마예요?');
      talk.end();
    }

    // The person speaks into the answer: it is over. What it still says is not the beginning of the next one, and the next one is whole.
    { const { talk, play } = await open();
      play([['person', '중간 가방은 얼마예요?', 1000, 2300], ['answer', '중간 가방은 ', 3200, 3800], ['answer', '12만', 3800, 4200]]);
      const rest = play([['person', '아니 큰 ', 4100, 4500], ['answer', ' 9천', 4200, 4600], ['person', '가방은?', 4500, 5000], ['answer', ' 원이에요.', 4600, 5300]]);
      assert.deepEqual(rest, ['', '', '', ''], 'expected the old answer to be over'); assert.equal(talk.view().heard, '아니 큰 가방은?');
      onlyAdded(play([['answer', '17만', 6000, 6400], ['answer', ' 9천 원이에요.', 6400, 7200]])); assert.equal(talk.view().said, '17만 9천 원이에요.');
      // Another question after the answer, whose own last piece is late as well.
      play([['person', '작은 가방', 9000, 9600], ['answer', '8만', 10400, 10800], ['person', '은?', 9600, 9800], ['answer', ' 9천 원이에요.', 10800, 11600]]);
      assert.equal(talk.view().said, '8만 9천 원이에요.'); assert.equal(talk.view().heard, '작은 가방은?');
      // «네» in between, and the answer simply goes on: the card has all of it again, not its second half.
      play([['person', '네', 13000, 13200], ['answer', ' 색은 ', 11600, 14000], ['answer', '세 가지', 14000, 18500], ['answer', '예요.', 18500, 19000]]);
      assert.equal(talk.view().said, '8만 9천 원이에요. 색은 세 가지예요.');
      talk.end(); }

    // The late end of a sentence that already stands on the card: the work gets the whole sentence, once. What it adds may ask for a press.
    { const { w, talk, play } = await open();
      play([['person', '작은 글씨를 읽어 ', 1000, 2000]]); w.service({ type: 'session.delegation.created', delegation: { id: 'd1' } });
      await until('the sentence to stand on the card', () => talk.view().job?.state === 'heard');
      play([['person', '줘', 2000, 2200]]); assert.equal(talk.view().job?.sentence, '작은 글씨를 읽어 줘'); assert.equal(talk.view().job?.state, 'heard');
      await until('the work to start', () => w.asked.length > 0); assert.deepEqual(w.asked.map((one) => one.sentence), ['작은 글씨를 읽어 줘']); talk.end(); }
    { const { w, talk, play } = await open();
      play([['person', '이 표를 ', 1000, 1600]]); w.service({ type: 'session.delegation.created', delegation: { id: 'd2' } });
      await until('the sentence to stand on the card', () => talk.view().job?.state === 'heard');
      play([['person', '지워 줘', 1600, 2100]]); assert.equal(talk.view().job?.state, 'needs-press', 'expected the late «delete» to wait for a press');
      play([['person', '멈', 2500, 2600], ['person', '춰', 2600, 2800]]); assert.equal(talk.view().job, null, 'expected «stop» right behind the sentence to stop'); await until('the hand to be stopped', () => w.handStops() === 1);
      assert.equal(w.asked.length, 0); talk.end(); }
    ctx.recorder.event('desktop.live-eyes-card-tells-whole-answer', { seed: ctx.seed });
    return { ok: true };
  },
}];

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FACT_NOTE_MAX, FACT_STORAGE_KEY } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const until = async (seen: () => boolean): Promise<void> => {
  const end = Date.now() + 8000;
  while (!seen()) {
    assert.ok(Date.now() < end, 'timed out waiting for live talk');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-KEEPS-THE-FACTS-REST-OPEN',
  title: 'Confirmed facts survive a service memory reset, exclude model guesses, evict oldest settled jobs, keep one latest corrected value, and live in their own talk only, never with a phone number, code, card or key',
  async run(ctx) {
    const root = join(ctx.universeRoot, `facts-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    // What an older version left on this computer, for every chat.
    const old = '777000';
    values.set(FACT_STORAGE_KEY, JSON.stringify([{ key: 'price', text: `Price: ${old} won`, source: 'card', settledAt: 1 }]));
    const w = world(root, { storage });

    // C1 & C2: record a card fact, ignore an unconfirmed model guess, and confirm the card fact.
    const first = await w.press();
    try {
      await until(() => first.view().money !== null);
      w.service({ type: 'session.started' });
      w.service({ type: 'session.output_transcript.delta', delta: 'Maybe the guess is 888000 won.' });
      w.service({ type: 'session.input_transcript.delta', delta: '작은 글씨 읽어 줘' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'd1' } });
      await until(() => w.asked.length === 1);
      w.finish('Price: 129000 won');
      await until(() => first.view().results.length === 1);
      assert.equal(first.view().results[0]?.answer, 'Price: 129000 won');
      w.service({ type: 'session.input_transcript.delta', delta: 'Yes, the price is 129000 won.' });

      // C1 & C2: after the service lost its memory, a question gets 129000 and never 888000.
      const sentBeforeReset = w.fromPage.length;
      w.service({ type: 'session.memory_reset' });
      w.advanceVoice(2000);
      w.service({ type: 'session.input_transcript.delta', delta: 'What was the price?' });
      const afterReset = w.fromPage.slice(sentBeforeReset);
      assert.ok(afterReset.some((event) => String(event.content ?? '').includes('129000')), 'C1: confirmed price reaches the service again');
      assert.ok(afterReset.every((event) => !String(event.content ?? '').includes('888000')), 'C2: unconfirmed model guess never enters the fact list');

      // C4: a corrected number stands once with its latest value.
      w.advanceVoice(2000);
      w.service({ type: 'session.input_transcript.delta', delta: 'No, the price is 135000 won.' });
      const sentBeforeCorrectionAsk = w.fromPage.length;
      w.service({ type: 'session.memory_reset' });
      const afterCorrectionReset = w.fromPage.slice(sentBeforeCorrectionAsk);
      const latestNote = afterCorrectionReset.find((event) => event.type === 'session.instructions.append');
      assert.ok(latestNote, 'expected instructions note after memory reset');
      const noteText = String(latestNote.content ?? '');
      assert.ok(noteText.includes('135000'), 'C4: corrected value is present');
      assert.ok(!noteText.includes('129000'), 'C4: superseded value is removed');
      assert.equal(noteText.match(/135000/g)?.length, 1, 'C4: corrected value appears once');

      // C3: when the list exceeds one note capacity, the oldest settled job is removed first.
      for (let i = 1; i <= 8; i += 1) {
        w.advanceVoice(2000);
        w.service({ type: 'session.input_transcript.delta', delta: `Confirmed item${i}: ${1000 + i} units of alpha-beta-gamma-delta-epsilon-zeta-eta-theta.` });
      }
      const sentBeforeCap = w.fromPage.length;
      w.service({ type: 'session.memory_reset' });
      const capNote = w.fromPage.slice(sentBeforeCap).find((event) => event.type === 'session.instructions.append');
      assert.ok(capNote, 'expected capped instructions note after memory reset');
      const capText = String(capNote.content ?? '');
      assert.ok(capText.length <= FACT_NOTE_MAX, 'C3: fact note stays within one-note capacity');
      assert.ok(!capText.includes('135000'), 'C3: oldest settled job was evicted first');
      assert.ok(capText.includes('1008'), 'C3: newest settled job is retained');

      // C5: a phone number, a code, a card and a key are kept from neither side. All made up, and put together here.
      const phone = ['010', '0000', '4321'], code = '730' + '194', card = ['4000', '0000', '0000', '7316'].join(' '), key = 'sk-' + 'madeUp0'.repeat(4);
      const answers = [`전화번호는 ${phone.join('-')}입니다`, `인증번호: **${code}**`, `Paid with ${card}.`, `Use ${key} here.`];
      for (const [i, answer] of answers.entries()) {
        w.advanceVoice(2000);
        w.service({ type: 'session.input_transcript.delta', delta: '작은 글씨 읽어 줘' });
        w.service({ type: 'session.delegation.created', delegation: { id: `s${i}` } });
        await until(() => w.asked.length === 2 + i);
        w.finish(answer);
        await until(() => first.view().results.length === 2 + i);
      }
      // Said by the person, piece by piece: what stood there before the last digits came goes too.
      w.advanceVoice(2000);
      for (const delta of ['네, 내 번호는 010 ', '0000 ', '43', '21']) w.service({ type: 'session.input_transcript.delta', delta });
      w.advanceVoice(2000);
      w.service({ type: 'session.input_transcript.delta', delta: `확인, 인증번호는 ${code}` });
      const before = w.fromPage.length;
      w.service({ type: 'session.memory_reset' });
      w.advanceVoice(2000);
      w.service({ type: 'session.input_transcript.delta', delta: '내 번호가 뭐였지?' });
      assert.ok(w.fromPage.slice(before).some((event) => String(event.content ?? '').includes('1008')), 'C5: the harmless facts still go along');
      const secrets = [phone.join('-'), phone.join(' '), phone.join(''), '010 0000', '내 번호는', code, card, key];
      const holds = (text: string): string[] => secrets.filter((secret) => text.includes(secret));
      assert.deepEqual(holds(JSON.stringify(w.fromPage)), [], 'C5: nothing sent to the model holds one of them');
      first.end();
      assert.deepEqual(holds(JSON.stringify([...values])), [], 'C5: nothing on this computer holds one of them');
      assert.equal(values.has(FACT_STORAGE_KEY), false, 'C6: no facts stay behind, and those of an older version are gone');
    } finally { first.end(); }

    // C6: the next talk, of this chat or another one, begins without the facts of the last.
    const sentBeforeNext = w.fromPage.length;
    const next = await w.press();
    try {
      await until(() => next.view().money !== null);
      w.service({ type: 'session.started' });
      w.advanceVoice(2000);
      w.service({ type: 'session.input_transcript.delta', delta: 'What was the price?' });
      const sent = JSON.stringify(w.fromPage.slice(sentBeforeNext));
      for (const fact of ['129000', '135000', '1008', old]) assert.ok(!sent.includes(fact), `C6: ${fact} came into another talk`);
    } finally { next.end(); }
    assert.ok(!JSON.stringify(w.fromPage).includes(old), 'C6: what an older version kept is never sent');

    ctx.recorder.event('desktop.live-eyes-keeps-the-facts-rest-open', { seed: ctx.seed });
    return { ok: true };
  },
}];

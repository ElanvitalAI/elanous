import { expect, test } from 'bun:test';
import type { StreamingSTTOpts } from '../voice/streaming-stt/streaming-stt-provider.js';
import { createHearings, notGiven, sentencesOf } from './hearing.js';
import { onlySaidIn, saidIn } from './said-in.js';

function room() {
  const made: { opts: StreamingSTTOpts; pushed: number; commits: number; aborted: boolean }[] = [];
  let clock = 0;
  const hearings = createHearings(async (opts) => {
    const one = { opts, pushed: 0, commits: 0, aborted: false };
    made.push(one);
    return { pushAudio: (pcm) => { one.pushed += pcm.byteLength; }, commit: () => { one.commits += 1; }, finalize: async () => {}, abort: async () => { one.aborted = true; }, isOpen: () => !one.aborted };
  }, { atOnce: 2, sentenceMs: 8_000, longestMs: 60_000 }, () => clock);
  return { made, hearings, tick: (ms: number) => { clock += ms; } };
}
async function lines(res: Response, count: number) {
  const reader = res.body!.getReader();
  const out: Record<string, unknown>[] = [];
  while (out.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    out.push(...new TextDecoder().decode(value).trim().split('\n').map((one) => JSON.parse(one) as Record<string, unknown>));
  }
  return { out, reader };
}

test('words grow, a sentence is settled, and leaving the page ends the paid line', async () => {
  const { made, hearings } = room();
  const res = (await hearings.start('listen', 'en'))!;
  const first = made[0]!;
  expect(first.opts).toMatchObject({ continuous: true, language: 'en' });
  first.opts.onPartial!('Ahoy');
  first.opts.onFinal!('Ahoy, matey.');
  const { out, reader } = await lines(res, 3);
  expect(out.slice(1)).toEqual([{ partial: 'Ahoy' }, { text: 'Ahoy, matey.' }]);
  const id = String(out[0]!.id);
  expect(hearings.push('listen', id, new Uint8Array(640))).toBe(true);
  expect(hearings.push('other', id, new Uint8Array(640))).toBe(false);
  expect(first.pushed).toBe(640);
  await reader.cancel();
  expect(first.aborted).toBe(true);
  expect(hearings.push('listen', id, new Uint8Array(640))).toBe(false);
});

test('a talk without a pause is settled after a while, and a forgotten line ends by itself', async () => {
  const { made, hearings, tick } = room();
  const { out } = await lines((await hearings.start('listen'))!, 1);
  const id = String(out[0]!.id);
  made[0]!.opts.onPartial!('and then the captain');
  tick(8_001);
  hearings.push('listen', id, new Uint8Array(2));
  expect(made[0]!.commits).toBe(1);
  tick(60_000);
  expect(hearings.push('listen', id, new Uint8Array(2))).toBe(false);
  expect(made[0]!.aborted).toBe(true);
});

test('no service that hears while people talk is null', async () => {
  expect(await createHearings(async () => null, { atOnce: 1, sentenceMs: 1, longestMs: 1 }).start('listen')).toBeNull();
});

test('a crowd leaves no pause: a sentence is given when the next one has begun, once, also after the ear corrected it', async () => {
  const { made, hearings } = room();
  const res = (await hearings.start('listen'))!;
  const { opts } = made[0]!;
  opts.onPartial!('Shiver me timbers.');
  opts.onPartial!('Shiver me timbers. There be treasure');
  opts.onPartial!('Shiver my timbers. There be treasure here. Bring me the map');
  // The final text joined two sentences and corrected a word: nothing comes twice and the last sentence is not lost.
  opts.onFinal!('Shiver my timbers. There be treasure, here. Bring me the map before the sun goes down.', 'en');
  opts.onFinal!('여기 앉아도 될까요? 네. 네.', 'ko');
  const { out } = await lines(res, 8);
  expect(out.slice(1)).toEqual([
    { partial: 'Shiver me timbers.' },
    { text: 'Shiver me timbers.' }, { partial: 'There be treasure' },
    { text: 'There be treasure here.' }, { partial: 'Bring me the map' },
    { text: 'Bring me the map before the sun goes down.', language: 'en' },
    { text: '여기 앉아도 될까요? 네. 네.', language: 'ko' },
  ]);
});

test('a chosen language holds: what a neighbour says in another one is not written down', async () => {
  const { made, hearings } = room();
  const res = (await hearings.start('listen', 'ja'))!;
  const { opts } = made[0]!;
  opts.onPartial!('여기 앉아도');
  opts.onFinal!('여기 앉아도 괜찮을까요? 次の電車は何番線から出ますか？', 'ja');
  opts.onFinal!('Treasure is found.', 'ja');
  opts.onFinal!('JRの切符はOKです。', 'ja');
  const { out } = await lines(res, 3);
  expect(out.slice(1)).toEqual([{ text: '次の電車は何番線から出ますか？', language: 'ja' }, { text: 'JRの切符はOKです。', language: 'ja' }]);
  expect([saidIn('本日はご来店ありがとうございます。', 'ko'), saidIn('本日はご来店です', 'zh'), saidIn('你好，欢迎', 'zh'), saidIn('¿Dónde está?', 'es'), saidIn('안녕하세요', 'en'), saidIn('3.', 'ja')]).toEqual([false, false, true, true, false, true]);
});

test('a language whose letters are not known here loses nothing, and one written in its own letters is heard', async () => {
  for (const [language, said] of [['bn', 'আপনি কেমন আছেন?'], ['ta', 'நீங்கள் எப்படி இருக்கிறீர்கள்?'], ['hi', 'आप कैसे हैं?'], ['ar', 'كيف حالك؟'], ['ka', 'როგორ ხართ?'], ['km', 'អ្នកសុខសប្បាយទេ?'], ['sr', 'Како сте?'], ['sr', 'Kako ste?']] as const) {
    const { made, hearings } = room();
    const res = (await hearings.start('listen', language))!;
    made[0]!.opts.onFinal!(said, language);
    expect((await lines(res, 2)).out[1]).toEqual({ text: said, language });
  }
  expect(saidIn('Treasure is found.', 'ja-JP')).toBe(false);
});

test('a finished sentence and one that still grows are looked at one by one', async () => {
  const { made, hearings } = room();
  const res = (await hearings.start('listen', 'ja'))!;
  made[0]!.opts.onPartial!('次の電車は何番線から出ますか？ 여기 앉아도');
  expect((await lines(res, 2)).out[1]).toEqual({ partial: '次の電車は何番線から出ますか？' });
  expect(onlySaidIn('すみません。 옆 사람 말입니다', 'ja')).toBe('すみません。');
  expect(onlySaidIn('Any words. 무엇이든', undefined)).toBe('Any words. 무엇이든');
});

test('sentences end in every script, a number does not end one', () => {
  expect(sentencesOf('It costs 3.5 dollars. すみません。写真を撮って')).toEqual({ done: ['It costs 3.5 dollars.', 'すみません。'], rest: '写真を撮って' });
  expect(notGiven(['No.', 'No.'], ['No.'])).toEqual(['No.']);
});

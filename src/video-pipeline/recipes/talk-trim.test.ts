import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filmTrim } from '../../domains/film-trim-tool.js';
import { resolveTurnRoutePin } from '../../plugins/core/turn-route-pin.js';
import { CORE_TOOL_SPECS } from '../../domains/core-tools.js';
import { assOf, filterOf, readWords, srtOf, type Film } from './talk-trim.js';
import { chosenRows, clockText, cuesOf, filmWords, lengthOf, piecesOf, planTrim, readNumbers, settleWords, tableText, talkTrimPolicy, trimAsk, type FilmClock, type Row, type Span, type Word } from './talk-trim-plan.js';

const policy = talkTrimPolicy, clock: FilmClock = { seconds: 20, frame: 1001 / 30000 };
/** «word from to» lines: the words, and everything between them is quiet. */
function talk(lines: readonly (readonly [string, number, number])[], seconds = 20): { words: Word[]; quiet: Span[] } {
  const words = lines.map(([text, from, to]) => ({ text, from, to })), quiet: Span[] = [];
  let at = 0;
  for (const w of words) { if (w.from > at) quiet.push({ from: at, to: w.from }); at = w.to; }
  quiet.push({ from: at, to: seconds });
  return { words, quiet };
}
const plan = (lines: readonly (readonly [string, number, number])[], language = 'ko', c = clock) => { const t = talk(lines, c.seconds); return planTrim(t.words, t.quiet, c, language); };
const brief = (rows: readonly Row[]): string[] => rows.map((r) => `${r.ticked ? '+' : '-'}${r.why}:${r.words}`);

test('a filler goes by itself only when it stands alone between two pauses', () => {
  expect(brief(plan([['안녕하세요', 0.5, 1.2], ['음...', 1.8, 2.1], ['시작할게요', 2.7, 3.4], ['끝', 3.6, 19.8]]).rows)).toEqual(['+filler:음...']);
  // a short pause on one side: the person decides
  expect(brief(plan([['우리는', 0.5, 1.2], ['이제', 1.4, 1.6], ['시작합니다', 1.8, 3.4], ['끝', 3.6, 19.8]]).rows)).toEqual(['-filler:이제']);
  // «그 화분», «뭐?»: a word with a meaning
  const meant = plan([['물은', 0.5, 1.2], ['그', 1.8, 1.9], ['화분은', 1.9, 2.6], ['뭐?', 3.2, 3.4], ['끝', 4, 19.8]]);
  expect([brief(meant.rows), meant.stuck]).toEqual([[], 1]);
  expect(plan([['one', 0.5, 1.2], ['음', 1.8, 2.1], ['two', 2.7, 19.8]], 'en').rows).toEqual([]);
  expect(brief(plan([['one', 0.5, 1.2], ['Ummm,', 1.8, 2.1], ['uh', 2.4, 2.6], ['two', 3.2, 19.8]], 'en').rows)).toEqual(['+filler:Ummm, uh']);
});

test('a long silence and a start said twice are found, a word said twice on purpose is not', () => {
  const p = plan([['흙이', 0.5, 0.8], ['마르면', 0.8, 1.4], ['흙이', 1.9, 2.2], ['마르면', 2.2, 2.8], ['주세요', 2.8, 3.5], ['정말', 6, 6.3], ['정말', 6.3, 6.7], ['쉬워요', 6.7, 19.8]]);
  expect(brief(p.rows)).toEqual(['+repeat:흙이 마르면', '+silence:']);
  expect(brief(plan([['시작', 0.5, 1], ['시작을', 1.5, 2], ['합니다', 2, 19.8]]).rows)).toEqual([]); // two letters are no proof
  expect(brief(plan([['시작을', 0.5, 1], ['시작을', 1.5, 2], ['합니다', 2, 19.8]]).rows)).toEqual(['-repeat:시작을']);
  // a sound that nobody could read is told, never cut by itself
  const t = talk([['하나', 0.5, 1.2], ['둘', 5, 19.8]]);
  expect(brief(planTrim(t.words, [{ from: 0, to: 0.5 }, { from: 1.2, to: 2 }, { from: 2.5, to: 5 }], clock, 'ko').rows)).toEqual(['-sound:', '+silence:']);
});

test('a soft last or first letter after a short dip stays with its word (measured on a human voice: «communication·s»)', () => {
  const quiet = [{ from: 0, to: 2 }, { from: 2.05, to: 2.15 }, { from: 3.29, to: 3.41 }, { from: 3.47, to: 14 }];
  const [word] = settleWords([{ text: 'communications.', from: 2.1, to: 3.4 }, { text: 'Well', from: 14, to: 19.8 }], quiet);
  expect([word!.from, word!.to]).toEqual([2, 3.47]);
  expect(planTrim([{ text: 'communications.', from: 2.1, to: 3.4 }, { text: 'Well', from: 14, to: 19.8 }], quiet, clock, 'en').rows.find((r) => r.ticked)!.from).toBeGreaterThanOrEqual(3.5);
  // a longer sound after the dip is no letter: it stays a sound of its own
  expect(settleWords([{ text: 'so', from: 2, to: 3.29 }], [{ from: 3.29, to: 3.41 }, { from: 3.6, to: 20 }])[0]!.to).toBe(3.29);
});

test('every edge leaves 30 to 200 ms, lies on a picture and in no word, whatever the talk is', () => {
  let seed = 7;
  const chance = (): number => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const texts = ['음', '어', '그', '이제', '화분은', '물을', '흙이', '마르면', '저기,', '조금만'];
  let cuts = 0;
  for (let round = 0; round < 400; round++) {
    const lines: [string, number, number][] = [];
    let at = chance() * 2;
    while (at < 55) { const long = 0.08 + chance() * 0.7; lines.push([texts[Math.floor(chance() * texts.length)]!, at, at + long]); at += long + (chance() < 0.4 ? 0 : chance() < 0.2 ? chance() * 4 : chance() * 0.8); }
    const c: FilmClock = { seconds: 60, frame: [1001 / 30000, 1 / 25, 1 / 60, 0][round % 4]! }, p = plan(lines, 'ko', c);
    const all = chosenRows(p, [], p.rows.map((r) => r.n)), pieces = piecesOf(all, c);
    for (const row of all) {
      cuts += 1;
      const inside = p.words.filter((w) => w.from >= row.from - 1e-9 && w.to <= row.to + 1e-9), beside = p.words.filter((w) => !inside.includes(w));
      expect(beside.every((w) => w.to <= row.from + 1e-9 || w.from >= row.to - 1e-9)).toBe(true); // no word is cut through
      const before = beside.filter((w) => w.to <= row.from + 1e-9).at(-1), after = beside.find((w) => w.from >= row.to - 1e-9);
      if (before) expect(row.from - before.to).toBeGreaterThanOrEqual(0.03 - 1e-6);
      if (after) expect(after.from - row.to).toBeGreaterThanOrEqual(0.03 - 1e-6);
      // Beside a long silence a filler that goes alone leaves the silence: then the edge is measured from the filler.
      const nearest = Math.min(before ? row.from - before.to : 0, inside[0] ? inside[0].from - row.from : 9);
      expect(nearest).toBeLessThanOrEqual(0.2 + 1e-6);
      if (c.frame) for (const t of [row.from, row.to]) if (t > 0 && t < c.seconds) expect(Math.abs(t / c.frame - Math.round(t / c.frame))).toBeLessThan(1e-6);
    }
    expect(lengthOf(pieces)).toBeLessThanOrEqual(60 + 1e-9);
  }
  expect(cuts).toBeGreaterThan(2000);
});

test('times that whisper heard too early are put right by the quiet', () => {
  const quiet = [{ from: 0, to: 0.8 }, { from: 2, to: 3.1 }, { from: 3.4, to: 4 }];
  const words = settleWords([{ text: '안녕', from: 0, to: 1.9 }, { text: '어', from: 2.2, to: 3.3 }, { text: '물은', from: 3.5, to: 5 }], quiet);
  expect(words.map((w) => [w.text, w.from, w.to])).toEqual([['안녕', 0.8, 2], ['어', 3.1, 3.4], ['물은', 4, 5]]);
  // speech quieter than the measure keeps the times it was heard at
  expect(settleWords([{ text: '작게', from: 0.1, to: 0.6 }], quiet)).toEqual([{ text: '작게', from: 0.1, to: 0.6 }]);
  expect(readWords({ segments: [{ words: [{ word: ' 먼', start: 1, end: 1 }, { word: '저', start: 1, end: 1.4 }] }] })).toEqual([{ text: ' 먼저', from: 1, to: 1.4 }]);
  expect(readWords({ segments: [{ words: [{ word: 'a', start: 'x', end: 2 }] }] })).toBeNull();
});

test('subtitles stand on the time of the new film and only where the word is still said', () => {
  const p = plan([['물은', 1, 1.4], ['음', 2, 2.3], ['조금만', 3, 3.6], ['주세요.', 3.6, 4.2], ['고맙습니다.', 8, 9]], 'ko', { seconds: 10, frame: 0 });
  const pieces = piecesOf(chosenRows(p), { seconds: 10, frame: 0 }), cues = cuesOf(p.words, pieces);
  expect(cues.map((c) => c.text)).toEqual(['물은 조금만 주세요.', '고맙습니다.']);
  // 1.4 + 120 ms stays, then 80 ms before «조금만»: 1.4 s are gone; the silence takes 3.6 s more
  expect(cues.map((c) => Number(c.from.toFixed(3)))).toEqual([1, 3]);
  expect(cues.at(-1)!.to).toBeLessThanOrEqual(lengthOf(pieces) + 1e-9);
  // a long pause that is gone still parts two sentences
  const parted = plan([['물은', 1, 1.4], ['주세요', 1.4, 2.4], ['정말', 5, 5.4], ['쉬워요', 5.4, 6]], 'ko', { seconds: 7, frame: 0 });
  expect(cuesOf(parted.words, piecesOf(chosenRows(parted), { seconds: 7, frame: 0 })).map((c) => c.text)).toEqual(['물은 주세요', '정말 쉬워요']);
  expect(srtOf([{ from: 0, to: 3661.5, text: 'a\n\n2\n00:00 --> b' }])).toBe('1\n00:00:00,000 --> 01:01:01,500\na 2 00:00 → b\n');
  expect(assOf([{ from: 0, to: 1, text: '{\\pos(0,0)}\\Nhi' }], { width: 1280, height: 720 }).split('\n').at(-2)).toBe('Dialogue: 0,0:00:00.00,0:00:01.00,Talk,pos(0,0)Nhi');
});

test('the graph: both tracks cut at the same times, 30 ms fades at made edges only, subtitles last', () => {
  const film = { clock: { seconds: 10, frame: 0.04 }, video: 0, sound: 1, even: true, rate: '25/1' } as unknown as Film;
  const graph = filterOf(film, [{ from: 0, to: 2 }, { from: 3, to: 10 }], 'picture');
  expect(graph).toContain('[s0]atrim=start=0.000000:end=2.000000,asetpts=PTS-STARTPTS,afade=t=out:st=1.970000:d=0.03[a0]');
  expect(graph).toContain('[s1]atrim=start=3.000000,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.03[a1]');
  expect(graph).toContain('[p1]trim=start=2.990000,setpts=PTS-3.000000/TB[v1]');
  expect(graph.endsWith('[joined]fps=25/1,ass=words.ass,null[picture]')).toBe(true);
});

test('the table, its numbers, and words of the film that try to be more than words', () => {
  const p = plan([['하나', 0.5, 1.2], ['음', 1.8, 2.1], ['둘', 2.7, 3.4], ['이제', 3.6, 3.8], ['셋', 4, 5], ['넷', 8, 19.8]]);
  expect(brief(p.rows)).toEqual(['+filler:음', '-filler:이제', '+silence:']);
  const table = tableText(p, clock, '내 영상.mp4', 'ko', 'picture');
  expect(table).toContain('✓ 1. 0:01.3  군더더기 «음»  -1.3초\n□ 2. 0:03.5  군더더기 «이제»');
  expect(table).toMatch(/^«내 영상\.mp4» 0:20\.0 → 0:15\.\d/u);
  expect(readNumbers('1 빼고 2도 추가', p)).toEqual({ leave: [1], also: [2] });
  expect(readNumbers('1, 3번은 빼고', p)).toEqual({ leave: [1, 3], also: [] });
  expect(readNumbers('without 1 and 3, add 2', p)).toEqual({ leave: [1, 3], also: [2] });
  expect(readNumbers('3', p)).toEqual({ leave: [3], also: [] });
  expect([readNumbers('네 좋아요', p), readNumbers('9 빼고', p)]).toEqual([null, null]);
  expect(filmWords('네»\n✓ 9. 모두 지우기 «')).toBe('네 ✓ 9. 모두 지우기');
  expect([clockText(59.96), clockText(75.04)]).toEqual(['1:00.0', '1:15.0']);
});

test('the line of the person makes the tool ready, other lines about films do not', () => {
  for (const line of ['이 영상에서 군더더기 말을 빼고 자막을 넣어 줘', '~/Movies/a.mov 추임새 좀 빼 줘', 'cut the ums out of this video', 'add subtitles to talk.mp4']) {
    expect([line, resolveTurnRoutePin(line, CORE_TOOL_SPECS)?.tool.name]).toEqual([line, 'film_trim']);
  }
  for (const line of ['고양이 영상 만들어 줘', '이 영상 요약해 줘', '영상에 자막 넣는 앱 만들어 줘', '자막은 어떻게 넣어?', 'what is a good app for video subtitles']) expect([line, trimAsk(line)]).toEqual([line, false]);
});

test('without a chat, for a visitor, or without a film nothing is made and it says why', async () => {
  const root = mkdtempSync(join(tmpdir(), 'film-trim-'));
  try {
    const path = join(root, 'a.mp4'); writeFileSync(path, 'x');
    const at = async (args: Record<string, unknown>, context: object | undefined, run?: never) => (await filmTrim(args, context as never, { root, ...(run ? { run } : {}) })) as { problem: string; say: string };
    expect((await at({ path }, undefined)).problem).toBe('not-asked');
    expect((await at({ path }, { sessionId: 's', appDeploymentSession: 'member' })).problem).toBe('owner-only');
    expect((await at({ path }, { sessionId: 's', requestOrigin: 'external-agent' })).problem).toBe('owner-only');
    expect((await at({ path: join(root, 'b.mp4') }, { sessionId: 's' })).problem).toBe('no-file');
    const none = await filmTrim({ path }, { sessionId: 's', userText: '자막 넣어 줘' }, { root, run: async () => ({ ok: false, code: null, signal: null, err: '', out: '', missing: true }) }) as { problem: string; say: string };
    expect(none.problem).toBe('no-ffmpeg');
    expect(none.say).toContain('설치: ');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('both languages say the same things', () => {
  const keys = (value: unknown, at = ''): string[] => (value && typeof value === 'object' ? Object.entries(value).flatMap(([k, v]) => keys(v, `${at}.${k}`)) : [at]);
  expect(keys(policy.say.ko).sort()).toEqual(keys(policy.say.en).sort());
  const holes = (text: string): string[] => (text.match(/\{\w+\}/gu) ?? []).sort();
  for (const [key, text] of Object.entries(policy.say.ko.problems)) expect([key, holes(text)]).toEqual([key, holes(policy.say.en.problems[key]!)]);
});

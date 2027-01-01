// MOTION-TRIMS-TALK-BY-WORDS — a talked film goes the whole way through the chat's own tool door: a film made here (tones stand for words, a
// low hum for the room), a played listener on PATH in place of whisper, the real ffmpeg, the real question road with a played person.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { coerceAskResult } from '../../../acp/ask-extensions.js';
import { getAskUserQuestionResolver, setAskUserQuestionResolver } from '../../../ask-user-question/tool.js';
import type { AskUserQuestionResult, Question } from '../../../ask-user-question/types.js';
import { buildCoreTools } from '../../../domains/core-tools.js';
import { runAsync } from '../../../video-pipeline/recipes/ffmpeg.js';
import { listenTo, openFilm } from '../../../video-pipeline/recipes/talk-trim.js';
import { chosenRows, cuesOf, lengthOf, piecesOf, planTrim, sayTrim, talkTrimPolicy } from '../../../video-pipeline/recipes/talk-trim-plan.js';
import type { SimWorldScenario } from '../types.js';

const SECONDS = 13, RATE = 48_000, FRAME = 1001 / 30_000, LIMIT = 60_000;
/** The word, when it really sounds, and when the played listener believes it does (as whisper does: too early, in the pause). */
const SAID: readonly (readonly [string, number, number, number, number])[] = [
  ['안녕하세요.', 0.5, 1.2, 0.1, 1.2], ['음...', 1.9, 2.15, 1.5, 2.1], ['물은', 2.8, 3.2, 2.5, 3.2], ['조금만.', 3.2, 3.8, 3.2, 3.8],
  ['그', 5.8, 5.95, 5.3, 5.95], ['화분은', 5.95, 6.5, 5.95, 6.5], ['흙이', 7, 7.3, 6.8, 7.3], ['마르면,', 7.3, 7.8, 7.3, 7.8],
  ['흙이', 8.2, 8.5, 8, 8.5], ['마르면', 8.5, 9, 8.5, 9], ['주세요.', 9, 9.6, 9, 9.6], ['이제', 9.8, 10, 9.7, 10], ['네,', 10.2, 10.6, 10.1, 10.6], ['모두', 10.6, 11, 10.6, 11], ['지우세요.', 11, 11.8, 11, 11.8],
];
const loud = (samples: Int16Array, from: number, to: number): number => {
  let sum = 0;
  const a = Math.max(0, Math.round(from * RATE)), b = Math.min(samples.length, Math.round(to * RATE));
  for (let i = a; i < b; i++) sum += samples[i]! ** 2;
  return Math.sqrt(sum / Math.max(1, b - a)) / 32768; // not-policy: full scale of a sample
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MOTION-TRIMS-TALK-BY-WORDS',
  title: 'A talked film is cut by its words only after the person’s yes, in one new file with subtitles; the original stays',
  async run({ recorder }) {
    const root = mkdtempSync(join(tmpdir(), 'talk-trim-scene-')), failures: string[] = [];
    const check = (name: string, ok: boolean, seen: unknown = ''): void => { recorder.event('talk-trim.check', { name, ok, seen }); if (!ok) failures.push(`${name}: ${JSON.stringify(seen)}`); };
    const before = { path: process.env.PATH, cache: process.env.XDG_CACHE_HOME, resolver: getAskUserQuestionResolver() };
    const must = async (bin: string, args: string[]): Promise<string> => { const r = await runAsync(bin, args, { timeoutMs: LIMIT }); if (!r.ok) throw new Error(`${bin}: ${r.err.slice(-500)}`); return r.out; };
    try {
      const bin = join(root, 'bin'), cache = join(root, 'cache'), films = join(root, 'films'), shelf = join(root, 'shelf'), heardLog = join(root, 'heard.log');
      for (const dir of [bin, films, join(cache, 'whisper')]) mkdirSync(dir, { recursive: true });
      const words = JSON.stringify({ language: 'ko', text: 'x', segments: [{ words: SAID.map(([word, , , start, end]) => ({ word: ` ${word}`, start, end })) }] });
      writeFileSync(join(bin, 'words.json'), words);
      writeFileSync(join(bin, 'whisper'), `#!/bin/sh\nif [ "$1" = --help ]; then exit 0; fi\necho "$*" >> '${heardLog}'\nwhile [ $# -gt 0 ]; do if [ "$1" = --output_dir ]; then out="$2"; fi; shift; done\ncp '${bin}/words.json' "$out/sound.json"\n`);
      chmodSync(join(bin, 'whisper'), 0o755); // not-policy: a program
      process.env.PATH = `${bin}${delimiter}${before.path ?? ''}`; process.env.XDG_CACHE_HOME = cache;
      const film = join(films, '화분 이야기.mp4'), gate = SAID.map(([, a, b]) => `between(t,${a},${b})`).join('+');
      await must('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=320x180:r=30000/1001:d=${SECONDS}`, '-f', 'lavfi', '-i', `aevalsrc='0.4*sin(2*PI*440*t)*(${gate})+0.004*sin(2*PI*55*t)':s=${RATE}:d=${SECONDS}`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-metadata', `comment=${root}`, film]); // a film of its own for each run: the words of a known one are kept
      const print = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex'), original = print(film);

      const cards: Question[] = [];
      let answer: (q: Question) => AskUserQuestionResult = () => ({ answers: {}, cancelled: true });
      setAskUserQuestionResolver(async (request) => { cards.push(request.questions[0]!); return answer(request.questions[0]!); });
      const press = (key: string) => (q: Question): AskUserQuestionResult => ({ answers: { [q.id]: sayTrim('ko', key) } });
      const tools = buildCoreTools();
      const ask = async (args: Record<string, unknown> = {}, path = film): Promise<Record<string, unknown>> => await tools.dispatch('film_trim', { path, ...args }, undefined, { sessionId: 'talk-trim-scene', surface: 'webchat', userText: '이 영상에서 군더더기 말을 빼고 자막을 넣어 줘' } as never) as Record<string, unknown>;

      // No listening model yet: it asks before anything is fetched, and a no fetches nothing.
      answer = press('no');
      let got = await ask();
      check('no model: asked first, nothing heard', got.problem === 'no-model' && cards.length === 1 && cards[0]!.question.includes('1.6GB') && !existsSync(heardLog), got);
      writeFileSync(join(cache, 'whisper', talkTrimPolicy.listen.models[0]!.file), '');

      // The table comes before any cut; without the person's own yes nothing is made.
      got = await ask();
      const table = cards.at(-1)!.question;
      check('the table names the places', ['군더더기 «음»', '긴 침묵', '되풀이한 시작 «흙이 마르면»', '□ 4. ', '군더더기 «이제»'].every((part) => table.includes(part)) && got.problem === 'refused', table);
      answer = (q) => ({ answers: { [q.id]: sayTrim('ko', 'yes') }, answeredBy: 'agent' });
      check('an AI that answers is no yes', (await ask()).problem === 'not-asked');
      answer = (q) => ({ answers: { [q.id]: 'Other' }, otherText: { [q.id]: '네 알아서 해 줘' } });
      check('words without a number cut nothing', (await ask()).problem === 'unclear');
      check('nothing was made so far', readdirSync(films).length === 1 && print(film) === original, readdirSync(films));

      answer = press('yes');
      got = await ask();
      const made = String(got.file);
      check('one new film beside the original', got.state === 'made' && readdirSync(films).length === 2 && made.startsWith(films) && got.places_cut === 3, got);
      check('the original is untouched', print(film) === original);
      check('the film was heard once, on this computer', readFileSync(heardLog, 'utf8').trim().split('\n').length === 1, readFileSync(heardLog, 'utf8'));
      if (got.state !== 'made') return { ok: false, diff: failures.join('\n') };

      const deps = { shelf }, opened = await openFilm(film, deps), heard = await listenTo(opened, deps), plan = planTrim(heard.words, heard.quiet, opened.clock, heard.language);
      const pieces = piecesOf(chosenRows(plan), opened.clock), cues = cuesOf(plan.words, pieces), result = await openFilm(made, deps);
      check('size and rate stay', result.width === 320 && result.height === 180 && result.rate === '30000/1001' && result.even, [result.width, result.height, result.rate]); // not-policy: the size made above
      check('the length is what the table said', Math.abs(result.clock.seconds - lengthOf(pieces)) < 0.06, [result.clock.seconds, lengthOf(pieces)]); // not-policy: two pictures

      const pcm = join(root, 'made.pcm');
      await must('ffmpeg', ['-v', 'error', '-i', made, '-map', '0:a', '-ac', '1', '-ar', String(RATE), '-f', 's16le', pcm]);
      const bytes = readFileSync(pcm), samples = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
      const newTime = (t: number): number | null => { let at = 0; for (const p of pieces) { if (t >= p.from && t < p.to) return at + t - p.from; at += p.to - p.from; } return null; };
      const gone = SAID.filter(([, a, b]) => newTime((a + b) / 2) === null).map(([word]) => word);
      check('only the filler and the first start are gone', gone.join(' ') === '음... 흙이 마르면,', gone);
      const cut = SAID.filter(([, a, b]) => newTime((a + b) / 2) !== null && (() => { const from = newTime(a + 0.005), to = newTime(b - 0.005); return from === null || to === null || Math.abs(to - from - (b - a - 0.01)) > 1e-6 || loud(samples, from, from + 0.02) < 0.15 || loud(samples, to - 0.02, to) < 0.15; })()); // not-policy: a tone is there or not
      check('every other word is whole, from its first to its last sound', cut.length === 0, cut);
      let at = 0;
      const joins = pieces.slice(0, -1).map((p) => (at += p.to - p.from));
      check('no click: the sound goes down to nothing at each join', joins.length === 3 && joins.every((t) => loud(samples, t - 0.002, t + 0.002) < 0.0015), joins.map((t) => [t, loud(samples, t - 0.002, t + 0.002), loud(samples, t - 0.06, t - 0.04)])); // not-policy: under the hum
      check('subtitles begin with the sound of their first word', cues.length > 3 && cues.every((c) => loud(samples, c.from + 0.02, c.from + 0.06) > 0.1 && loud(samples, c.from - 0.06, c.from - 0.03) < 0.32), cues); // not-policy: a tone is there or not
      check('the removed filler is in no subtitle', !cues.some((c) => c.text.includes('음')));
      if (got.subtitles) {
        const streams = JSON.parse(await must('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', made])) as { streams: { codec_type: string }[] };
        const track = streams.streams.some((s) => s.codec_type === 'subtitle'), said = String(got.say).includes(sayTrim('ko', 'subtitles_track'));
        check('letters in the picture, or a track and a word about it', track === said, { track, said });
      }

      // Struck out by number, and an offered place added.
      answer = (q) => ({ answers: { [q.id]: 'Other' }, otherText: { [q.id]: '1 빼고 4 추가' } });
      got = await ask({ subtitles: false });
      check('rows struck out and added by number', got.state === 'made' && got.places_cut === 3 && got.file !== made && got.subtitles === 0 && got.heard_before === true, got);
      // The rows pressed on the card, as they come over the wire of the chat: row 1 kept, the offered row 4 cut; a row that is not there is nothing.
      answer = (q) => coerceAskResult(JSON.parse(JSON.stringify({ answers: { [q.id]: sayTrim('ko', 'yes') }, ticked: { [q.id]: ['2', '4', '999'] } })));
      got = await ask({ subtitles: false });
      const rows = cards.at(-1)!.rows?.items ?? [];
      check('rows pressed on the card', got.state === 'made' && got.places_cut === 2 && rows.length === plan.rows.length && rows.every((row) => cards.at(-1)!.question.includes(row.text)), [got, rows]);
      answer = (q) => ({ answers: { [q.id]: sayTrim('ko', 'yes') }, ticked: { [q.id]: [] } });
      check('every row kept and no subtitles: nothing is made', (await ask({ subtitles: false })).problem === 'refused');
      answer = press('only');
      got = await ask();
      check('only subtitles: the film keeps its length', got.state === 'made' && got.places_cut === 0 && Math.abs((await openFilm(String(got.file), deps)).clock.seconds - opened.clock.seconds) < 0.1, got); // not-policy: three pictures

      // A film marked as turned on its side stays upright.
      const turned = join(films, 'turned.mp4');
      await must('ffmpeg', ['-v', 'error', '-display_rotation', '90', '-i', film, '-c', 'copy', turned]);
      answer = press('yes');
      got = await ask({}, turned);
      const upright = got.state === 'made' ? await openFilm(String(got.file), deps) : null;
      check('a turned film stays as it is shown', upright?.width === 180 && upright.height === 320, [got, upright?.width, upright?.height]); // not-policy: the size made above

      // No sound track, no speech, no word times, a listener that does not start, none at all.
      const mute = join(films, 'mute.mp4'), still = join(films, 'still.mp4'), other = join(films, 'other.mp4');
      await must('ffmpeg', ['-v', 'error', '-i', film, '-an', '-c', 'copy', mute]);
      await must('ffmpeg', ['-v', 'error', '-i', film, '-af', 'volume=0', '-c:v', 'copy', still]);
      await must('ffmpeg', ['-v', 'error', '-i', film, '-af', 'volume=0.9', '-c:v', 'copy', other]);
      const count = readdirSync(films).length;
      check('no sound track', (await ask({}, mute)).problem === 'no-sound');
      check('no speech', (await ask({}, still)).problem === 'no-speech');
      writeFileSync(join(bin, 'words.json'), JSON.stringify({ language: 'ko', text: '안녕', segments: [{ text: '안녕' }] }));
      check('no word times', (await ask({}, other)).problem === 'no-words');
      writeFileSync(join(bin, 'whisper'), '#!/bin/sh\nexit 1\n');
      check('a listener that does not start', (await ask({}, other)).problem === 'listener-failed');
      rmSync(join(bin, 'whisper'));
      // A computer that has ffmpeg and no listener at all.
      for (const tool of ['ffmpeg', 'ffprobe']) symlinkSync(Bun.which(tool, { PATH: before.path ?? '' })!, join(bin, tool));
      process.env.PATH = [bin, '/usr/bin', '/bin'].join(delimiter);
      got = await ask({}, other);
      check('no listener: it says what to install and cuts nothing', got.problem === 'no-listener' && String(got.say).includes('whisper') && readdirSync(films).length === count, got);
      check('the original is still the same', print(film) === original);
      recorder.event('talk-trim.result', { table, pieces, cues, frame: FRAME });
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      setAskUserQuestionResolver(before.resolver);
      if (before.path === undefined) delete process.env.PATH; else process.env.PATH = before.path;
      if (before.cache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = before.cache;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];

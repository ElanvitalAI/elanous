/**
 * MOTION-TRIMS-TALK-BY-WORDS — a film in which somebody talks, made shorter by its words: listen on this computer (whisper with the time of
 * each word, as recipes/broll.ts does), plan (talk-trim-plan.ts), and make ONE new film with one ffmpeg run, subtitles last.
 * The film is read and never written, nothing leaves this computer, and there is no paid way out: without word times it says so and stops.
 * 세 얼굴: 관측 = `video.talk-trim heard|made|stopped` / 판단 근거 = the table of rows / 인계 = one plain sentence per problem in the policy.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { runAsync, type MediaRunOptions, type MediaRunResult } from './ffmpeg.js';
import { cuesOf, lengthOf, piecesOf, talkTrimPolicy, type Cue, type FilmClock, type Row, type Span, type SubtitleWay, type TalkTrimPolicy, type TrimPlan, type Word } from './talk-trim-plan.js';

export type MediaRunner = (bin: string, args: readonly string[], options: MediaRunOptions) => Promise<MediaRunResult>;
export interface TrimDeps { readonly run?: MediaRunner; readonly policy?: TalkTrimPolicy; readonly signal?: AbortSignal; /** Where the words of each film are kept. */ readonly shelf: string; readonly env?: NodeJS.ProcessEnv }
/** Why nothing was made: a key of `say.*.problems` in the policy. */
export class TrimProblem extends Error {
  constructor(readonly problem: string, readonly detail = '') { super(detail ? `${problem}: ${detail}` : problem); }
}

export interface Film {
  readonly path: string; readonly name: string; readonly clock: FilmClock; readonly rate: string; readonly even: boolean;
  /** As it is shown: a film turned on its side by its own mark counts turned. */
  readonly width: number; readonly height: number; readonly video: number; readonly sound: number;
  readonly tenBit: boolean; readonly colours: readonly string[]; readonly stamp: string;
}
export interface Heard { readonly words: readonly Word[]; readonly quiet: readonly Span[]; readonly language: string }

const stampOf = (path: string): string => { const s = statSync(path); return `${s.size}:${s.mtimeMs}:${s.ino}`; };
export const filmChanged = (film: Film): boolean => { try { return stampOf(film.path) !== film.stamp; } catch { return true; } };
const MINUTE = 60_000; // not-policy: milliseconds in a minute
const limitOf = (minutes: { readonly minutes_least: number; readonly minutes_per_film_minute: number }, seconds: number): number => Math.max(minutes.minutes_least, minutes.minutes_per_film_minute * seconds / 60) * MINUTE; // not-policy: seconds in a minute

async function ran(deps: TrimDeps, bin: string, args: readonly string[], options: Omit<MediaRunOptions, 'signal'>, problem = 'failed'): Promise<MediaRunResult> {
  const done = await (deps.run ?? runAsync)(bin, args, { ...options, ...(deps.signal ? { signal: deps.signal } : {}) });
  if (deps.signal?.aborted) throw new TrimProblem('stopped');
  if (done.missing) throw new TrimProblem(bin === (deps.policy ?? talkTrimPolicy).listen.command ? 'no-listener' : 'no-ffmpeg');
  if (done.timedOut) throw new TrimProblem('too-long');
  if (!done.ok) throw new TrimProblem(problem, done.err.slice(-400)); // not-policy: the end of an error line, for the log
  return done;
}

interface Stream { index: number; codec_type?: string; width?: number; height?: number; pix_fmt?: string; r_frame_rate?: string; avg_frame_rate?: string; start_time?: string; sample_aspect_ratio?: string;
  color_primaries?: string; color_transfer?: string; color_space?: string; color_range?: string; disposition?: { attached_pic?: number }; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }
const ratio = (value = ''): number => { const [n, d] = value.split('/').map(Number); return n && d ? n / d : 0; };

export async function openFilm(path: string, deps: TrimDeps): Promise<Film> {
  const policy = deps.policy ?? talkTrimPolicy;
  let file = false;
  try { file = statSync(path).isFile(); } catch { /* said below */ }
  if (!file) throw new TrimProblem('no-file');
  if (!policy.films.includes(extname(path).toLowerCase())) throw new TrimProblem('not-a-film');
  const said = await ran(deps, 'ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], { timeoutMs: MINUTE }, 'not-a-film');
  let read: { streams?: Stream[]; format?: { duration?: string; start_time?: string } };
  try { read = JSON.parse(said.out); } catch { throw new TrimProblem('not-a-film'); }
  const video = read.streams?.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic), sound = read.streams?.find((s) => s.codec_type === 'audio');
  const seconds = Number(read.format?.duration);
  if (!video?.width || !video.height || !(seconds > 0)) throw new TrimProblem('not-a-film');
  if (!sound) throw new TrimProblem('no-sound');
  const told = ratio(video.r_frame_rate), real = ratio(video.avg_frame_rate), even = told > 0 && Math.abs(told - real) / told < 0.0005; // not-policy: rounding of a rate
  const turned = Math.abs(video.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation ?? Number(video.tags?.rotate ?? 0)) % 180 === 90;
  const start = Number(video.start_time) - Number(read.format?.start_time);
  const colours = ([['-color_primaries', video.color_primaries], ['-color_trc', video.color_transfer], ['-colorspace', video.color_space], ['-color_range', video.color_range]] as const)
    .flatMap(([flag, value]) => (value && value !== 'unknown' && value !== 'reserved' ? [flag, value] : []));
  return { path, name: basename(path), rate: video.r_frame_rate ?? '', even, video: video.index, sound: sound.index, stamp: stampOf(path), colours,
    width: turned ? video.height : video.width, height: turned ? video.width : video.height, tenBit: /1[02](?:le|be)$/u.test(video.pix_fmt ?? ''),
    clock: { seconds, frame: even ? 1 / told : 0, first: Number.isFinite(start) ? start : 0 } };
}

const modelShelf = (env: NodeJS.ProcessEnv): string => join(env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'whisper');
/** The model that is on this computer already, or null: then `download` has to be fetched once. */
export function modelHere(deps: Pick<TrimDeps, 'policy' | 'env'>): string | null {
  return (deps.policy ?? talkTrimPolicy).listen.models.find((m) => existsSync(join(modelShelf(deps.env ?? process.env), m.file)))?.name ?? null;
}
export const downloadSize = (policy: TalkTrimPolicy = talkTrimPolicy): string => ((policy.listen.models.find((m) => m.name === policy.listen.download)?.megabytes ?? 0) / 1000).toFixed(1);

async function fingerprint(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(path)) hash.update(part as Buffer);
  return hash.digest('hex');
}

function readQuiet(err: string, seconds: number): Span[] {
  const quiet: { from: number; to: number }[] = [];
  for (const m of err.matchAll(/silence_(start|end):\s*(-?[\d.]+)/gu)) {
    if (m[1] === 'start') quiet.push({ from: Math.max(0, Number(m[2])), to: seconds });
    else if (quiet.length) quiet.at(-1)!.to = Number(m[2]);
  }
  return quiet.filter((q) => q.to > q.from);
}

/** The words with their times as whisper wrote them. A word without a length keeps its letters: they go to the word beside it. */
export function readWords(written: unknown): Word[] | null {
  const segments = (written as { segments?: { words?: { word?: unknown; start?: unknown; end?: unknown }[] }[] } | null)?.segments;
  if (!Array.isArray(segments)) return null;
  const words: { text: string; from: number; to: number }[] = [];
  let waiting = '';
  for (const w of segments.flatMap((s) => (Array.isArray(s?.words) ? s.words : []))) {
    if (typeof w?.word !== 'string' || typeof w.start !== 'number' || typeof w.end !== 'number' || !Number.isFinite(w.start) || !Number.isFinite(w.end)) return null;
    if (w.end <= w.start) { waiting += w.word; continue; }
    words.push({ text: `${waiting}${w.word}`, from: w.start, to: w.end });
    waiting = '';
  }
  if (waiting && words.length) words.at(-1)!.text += waiting;
  return words;
}

export interface ListenOptions { /** The language spoken in the film, when the person said it. */ readonly language?: string; /** The person agreed to fetch the model once. */ readonly fetchModel?: boolean }
/** Words and quiet places of the film: from the shelf when this very film was heard before, else by whisper on this computer. */
export async function listenTo(film: Film, deps: TrimDeps, options: ListenOptions = {}): Promise<Heard & { readonly kept: boolean }> {
  const policy = deps.policy ?? talkTrimPolicy, env = deps.env ?? process.env, { listen } = policy;
  const language = options.language && options.language in policy.fillers ? options.language : '';
  const way = createHash('sha256').update(JSON.stringify([listen.args, listen.prompts, listen.quiet_db, listen.quiet_least_ms, language])).digest('hex').slice(0, 12); // not-policy: a short name
  const kept = join(deps.shelf, `${await fingerprint(film.path)}-${way}.json`);
  try {
    const heard = JSON.parse(readFileSync(kept, 'utf8')) as Heard;
    if (Array.isArray(heard.words) && heard.words.length && Array.isArray(heard.quiet)) { debug.log('video.talk-trim', 'heard', { kept: true, words: heard.words.length }); return { ...heard, kept: true }; }
  } catch { /* not heard yet */ }
  const work = mkdtempSync(join(tmpdir(), 'talk-trim-'));
  try {
    const wav = join(work, 'sound.wav'), least = listen.quiet_least_ms / 1000; // not-policy: milliseconds in a second
    const sound = await ran(deps, 'ffmpeg', ['-hide_banner', '-nostats', '-y', '-i', film.path, '-map', `0:${film.sound}`, '-af', `aresample=async=1:first_pts=0,silencedetect=n=${listen.quiet_db}dB:d=${least}`,
      '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], { timeoutMs: limitOf(policy.picture, film.clock.seconds) }, 'not-a-film');
    const quiet = readQuiet(sound.err, film.clock.seconds);
    if (film.clock.seconds - lengthOf(quiet) < policy.words.sound_least_ms / 1000) throw new TrimProblem('no-speech'); // not-policy: milliseconds in a second
    const here = modelHere(deps);
    if (!here && !options.fetchModel) {
      await ran(deps, listen.command, ['--help'], { timeoutMs: 2 * MINUTE, env: listenerEnv(env) }, 'listener-failed'); // no question about a model for a program that is not there
      throw new TrimProblem('no-model');
    }
    const prompt = language ? listen.prompts[language] : undefined;
    await ran(deps, listen.command, [wav, '--model', here ?? listen.download, ...listen.args, '--output_dir', work, ...(language ? ['--language', language] : []), ...(prompt ? ['--initial_prompt', prompt] : [])],
      { timeoutMs: limitOf(listen, film.clock.seconds), env: listenerEnv(env), cwd: work }, 'listener-failed');
    let written: unknown;
    try { written = JSON.parse(readFileSync(join(work, 'sound.json'), 'utf8')); } catch { throw new TrimProblem('no-words'); }
    const words = readWords(written);
    if (!words?.length) throw new TrimProblem(words && !String((written as { text?: unknown }).text ?? '').trim() ? 'no-speech' : 'no-words');
    const spoken = (written as { language?: unknown }).language, heard: Heard = { words, quiet, language: typeof spoken === 'string' ? spoken : language };
    mkdirSync(deps.shelf, { recursive: true, mode: 0o700 });
    const part = `${kept}.${randomUUID()}.part`;
    writeFileSync(part, JSON.stringify(heard), { mode: 0o600 });
    renameSync(part, kept);
    debug.log('video.talk-trim', 'heard', { kept: false, words: words.length, quiet: quiet.length, seconds: Math.round(film.clock.seconds) });
    return { ...heard, kept: false };
  } finally { rmSync(work, { recursive: true, force: true }); }
}
/** Whisper is a Python program: on a Korean Windows it writes its file in the old letters unless it is told not to. */
const listenerEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' });

/** An ffmpeg that can draw letters into the picture: the usual one, or the full one of Homebrew, whose usual one cannot since its version 8. */
async function letterDrawer(deps: TrimDeps): Promise<string | null> {
  const policy = deps.policy ?? talkTrimPolicy;
  for (const bin of ['ffmpeg', ...policy.subtitles.letter_drawers.filter((path) => existsSync(path))]) {
    if (/^\s*\S+\s+ass\s/mu.test((await ran(deps, bin, ['-hide_banner', '-filters'], { timeoutMs: MINUTE })).out)) return bin;
  }
  return null;
}
export const subtitleWay = async (deps: TrimDeps): Promise<SubtitleWay> => ((await letterDrawer(deps)) ? 'picture' : 'track');

const two = (value: number, places = 2): string => String(value).padStart(places, '0');
function stamp(seconds: number, comma: boolean): string {
  const all = Math.max(0, Math.round(seconds * 1000)), h = Math.floor(all / 3_600_000), m = Math.floor(all / 60_000) % 60, s = Math.floor(all / 1000) % 60, rest = all % 1000; // not-policy: parts of a clock
  return comma ? `${two(h)}:${two(m)}:${two(s)},${two(rest, 3)}` : `${h}:${two(m)}:${two(s)}.${two(Math.min(99, Math.floor(rest / 10)))}`; // not-policy: hundredths
}
export const srtOf = (cues: readonly Cue[]): string => cues.map((c, i) => `${i + 1}\n${stamp(c.from, true)} --> ${stamp(c.to, true)}\n${c.text.replace(/\s+/gu, ' ').replace(/-->/gu, '→')}\n`).join('\n');
/** Letters of the film can be no command of the subtitle format. */
export function assOf(cues: readonly Cue[], film: Pick<Film, 'width' | 'height'>, policy: TalkTrimPolicy = talkTrimPolicy): string {
  const s = policy.subtitles, short = Math.min(film.width, film.height), size = Math.round(short * s.height_share), side = Math.round(film.width * 0.06); // not-policy: the edge of the picture stays free
  return ['[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${film.width}`, `PlayResY: ${film.height}`, 'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]', 'Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Talk,${s.fonts[process.platform] ?? s.fonts.linux},${size},&H00FFFFFF,&H00000000,&H80000000,-1,1,${Math.max(1, Math.round(size / 14))},0,2,${side},${side},${Math.round(film.height * s.bottom_share)},1`, '', // not-policy: outline of a letter
    '[Events]', 'Format: Layer, Start, End, Style, Text',
    ...cues.map((c) => `Dialogue: 0,${stamp(c.from, false)},${stamp(c.to, false)},Talk,${c.text.replace(/\s+/gu, ' ').replace(/[{}\\]/gu, '')}`), ''].join('\n');
}

const at = (seconds: number): string => seconds.toFixed(6);
/** One graph: every piece cut on both tracks at the same two times, joined, and only then the subtitles. */
export function filterOf(film: Film, pieces: readonly Span[], subtitles: SubtitleWay, policy: TalkTrimPolicy = talkTrimPolicy): string {
  const n = pieces.length, fade = policy.picture.fade_ms / 1000, near = film.clock.frame / 4, end = film.clock.seconds; // not-policy: a quarter picture, so that rounding takes no wrong one
  const label = (name: string): string => pieces.map((_, i) => `[${name}${i}]`).join('');
  return [
    `[0:${film.video}]split=${n}${label('p')}`, `[0:${film.sound}]aresample=async=1:first_pts=0,asplit=${n}${label('s')}`,
    ...pieces.flatMap((p, i) => {
      const long = p.to - p.from, last = p.to >= end - 1e-6;
      const fades = [...(p.from > 0 ? [`afade=t=in:st=0:d=${fade}`] : []), ...(last ? [] : [`afade=t=out:st=${at(Math.max(0, long - fade))}:d=${fade}`])];
      return [`[p${i}]trim=start=${at(Math.max(0, p.from - near))}${last ? '' : `:end=${at(p.to - near)}`},setpts=PTS-${at(p.from)}/TB[v${i}]`,
        `[s${i}]${[`atrim=start=${at(p.from)}${last ? '' : `:end=${at(p.to)}`}`, 'asetpts=PTS-STARTPTS', ...fades].join(',')}[a${i}]`];
    }),
    `${pieces.map((_, i) => `[v${i}][a${i}]`).join('')}concat=n=${n}:v=1:a=1[joined][sound]`,
    `[joined]${[...(film.even ? [`fps=${film.rate}`] : []), ...(subtitles === 'picture' ? ['ass=words.ass'] : []), 'null'].join(',')}[picture]`,
  ].join(';');
}

function freePlace(film: Film, folder: string, mark: string): string[] {
  const stem = basename(film.path, extname(film.path));
  return Array.from({ length: 99 }, (_, i) => join(folder, `${stem} (${mark}${i ? ` ${i + 1}` : ''}).mp4`)); // not-policy: names to try
}

export interface MadeFilm { readonly path: string; readonly seconds: number; readonly cues: readonly Cue[]; readonly pieces: readonly Span[]; readonly subtitles: SubtitleWay }
/** Makes the new film beside the old one (or in the folder of downloads), under a name that nobody has yet. */
export async function makeFilm(film: Film, plan: TrimPlan, cuts: readonly Row[], options: { readonly subtitles: SubtitleWay; readonly mark: string; /** false: the old film lies where nobody would look for a new one. */ readonly beside?: boolean }, deps: TrimDeps): Promise<MadeFilm> {
  const policy = deps.policy ?? talkTrimPolicy;
  if (filmChanged(film)) throw new TrimProblem('changed');
  const pieces = piecesOf(cuts, film.clock), cues = options.subtitles === 'none' ? [] : cuesOf(plan.words, pieces, policy), wanted = lengthOf(pieces);
  if (!pieces.length || (!cuts.length && !cues.length)) throw new TrimProblem('nothing');
  const work = mkdtempSync(join(tmpdir(), 'talk-trim-'));
  try {
    writeFileSync(join(work, 'words.ass'), assOf(cues, film, policy));
    writeFileSync(join(work, 'words.srt'), srtOf(cues));
    const track = options.subtitles === 'track', codec = film.tenBit ? policy.picture.codec_ten_bit : policy.picture.codec, out = join(work, 'film.mp4');
    const bin = options.subtitles === 'picture' ? await letterDrawer(deps) ?? 'ffmpeg' : 'ffmpeg';
    await ran(deps, bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', film.path, ...(track ? ['-i', 'words.srt'] : []), '-filter_complex', filterOf(film, pieces, options.subtitles, policy),
      '-map', '[picture]', '-map', '[sound]', ...(track ? ['-map', '1:0', '-c:s', 'mov_text', '-disposition:s:0', 'default'] : []), '-map_chapters', '-1', '-c:v', codec.name, ...codec.args, ...film.colours, ...policy.picture.sound,
      '-movflags', '+faststart', out], { timeoutMs: limitOf(policy.picture, film.clock.seconds), cwd: work });
    // What was made is measured before it is handed over: the length, the size and the direction.
    const made = await openFilm(out, deps);
    if (Math.abs(made.clock.seconds - wanted) > policy.picture.length_slack_ms / 1000 || made.width !== film.width || made.height !== film.height) { // not-policy: milliseconds in a second
      throw new TrimProblem('failed', `made ${made.width}x${made.height} ${made.clock.seconds.toFixed(3)}s, wanted ${film.width}x${film.height} ${wanted.toFixed(3)}s`);
    }
    if (filmChanged(film)) throw new TrimProblem('changed');
    for (const folder of [...(options.beside === false ? [] : [dirname(film.path)]), join(homedir(), policy.picture.other_folder)]) {
      for (const path of freePlace(film, folder, options.mark)) {
        if (existsSync(path)) continue;
        try {
          copyFileSync(out, path, constants.COPYFILE_EXCL);
          debug.log('video.talk-trim', 'made', { cuts: cuts.length, subtitles: options.subtitles, before: Math.round(film.clock.seconds * 10) / 10, after: Math.round(made.clock.seconds * 10) / 10 }); // not-policy: tenths
          return { path, seconds: made.clock.seconds, cues, pieces, subtitles: options.subtitles };
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EEXIST') continue;
          rmSync(path, { force: true }); // our own half copy: nobody had this name
          if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS' && code !== 'ENOENT') throw new TrimProblem('failed', String(code));
          break; // this folder takes no file: the next one
        }
      }
    }
    throw new TrimProblem('failed', 'no folder took the file');
  } finally { rmSync(work, { recursive: true, force: true }); }
}

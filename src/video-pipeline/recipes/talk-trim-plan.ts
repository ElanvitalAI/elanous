/**
 * MOTION-TRIMS-TALK-BY-WORDS — which places of a talked film can be cut, by the time of its words. Numbers in, numbers out: no file and
 * no program is touched here. The rules of method (cut at the edge of a word, leave 30-200 ms, subtitles on the new film's time) follow
 * browser-use/video-use (MIT); the code is our own. Every size and every filler lives in graphs/policies/talk-trim.yaml.
 */
import type { QuestionRows } from '../../ask-user-question/types.js';
import policyFile from '../../../graphs/policies/talk-trim.yaml';

export type Lang = 'ko' | 'en';
export type Why = 'filler' | 'silence' | 'repeat' | 'sound';
interface Codec { readonly name: string; readonly args: readonly string[] }
export type Say = Readonly<Record<string, string>> & { readonly why: Readonly<Record<Why, string>>; readonly problems: Readonly<Record<string, string>> };
export interface TalkTrimPolicy {
  readonly listen: { readonly command: string; readonly models: readonly { readonly name: string; readonly file: string; readonly megabytes: number }[]; readonly download: string;
    readonly args: readonly string[]; readonly prompts: Readonly<Record<string, string>>; readonly quiet_db: number; readonly quiet_least_ms: number; readonly minutes_least: number; readonly minutes_per_film_minute: number };
  readonly words: { readonly drift_ms: number; readonly inner_quiet_ms: number; readonly sound_least_ms: number };
  readonly cuts: { readonly edge_least_ms: number; readonly edge_most_ms: number; readonly after_word_ms: number; readonly before_word_ms: number; readonly alone_pause_ms: number;
    readonly long_silence_ms: number; readonly repeat_words_most: number; readonly repeat_letters_least: number; readonly gain_least_ms: number; readonly rows_most: number };
  readonly fillers: Readonly<Record<string, readonly string[]>>;
  readonly picture: { readonly fade_ms: number; readonly codec: Codec; readonly codec_ten_bit: Codec; readonly sound: readonly string[]; readonly minutes_least: number; readonly minutes_per_film_minute: number; readonly length_slack_ms: number; readonly other_folder: string };
  readonly subtitles: { readonly letters_most: number; readonly letters_most_wide: number; readonly seconds_most: number; readonly seconds_least: number; readonly pause_breaks_ms: number; readonly linger_ms: number;
    readonly height_share: number; readonly bottom_share: number; readonly letter_drawers: readonly string[]; readonly fonts: Readonly<Record<string, string>> };
  readonly films: readonly string[];
  readonly line: { readonly things: readonly string[]; readonly asks: readonly string[]; readonly questions: readonly string[]; readonly max_chars: number; readonly note: Readonly<Record<Lang, string>> };
  readonly say: Readonly<Record<Lang, Say>>;
  readonly install: Readonly<Record<'ffmpeg' | 'whisper', Readonly<Record<string, string>>>>;
  readonly numbers: { readonly leave: readonly string[]; readonly add: readonly string[] };
}
export const talkTrimPolicy = policyFile as unknown as TalkTrimPolicy;

/** Seconds on the film's own clock. */
export interface Span { readonly from: number; readonly to: number }
export interface Word extends Span { readonly text: string }
/** A word, or a sound between words that nobody could read as one. */
interface Unit extends Word { readonly sound?: true }
export interface Row extends Span { readonly n: number; readonly why: Why; readonly words: string; readonly ticked: boolean }
export interface TrimPlan { readonly rows: readonly Row[]; readonly words: readonly Word[]; readonly stuck: number; readonly more: number; readonly seconds: number }
export interface FilmClock { readonly seconds: number; /** One picture of a film with an even rate, or 0. */ readonly frame: number; /** The time of its first picture. */ readonly first?: number }

const ms = (value: number): number => value / 1000;
const bare = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');

/** Whisper's times put right by the measured quiet: nobody speaks where the film is quiet. */
export function settleWords(heard: readonly Word[], quiet: readonly Span[], policy: TalkTrimPolicy = talkTrimPolicy): Word[] {
  const drift = ms(policy.words.drift_ms), inner = ms(policy.words.inner_quiet_ms), least = ms(policy.words.sound_least_ms);
  const words = heard.filter((w) => bare(w.text) && w.to > w.from).map((w) => ({ text: w.text, from: w.from, to: w.to })).sort((a, b) => a.from - b.from);
  words.forEach((word, i) => {
    const before = words[i - 1], own = quiet.filter((q) => q.to > word.from && q.from < word.to);
    if (own.some((q) => q.from <= word.from && q.to >= word.to)) return; // quieter than the measure: whisper's own times stay
    for (const q of own) {
      if (q.from <= word.from) word.from = q.to;
      else if (q.to >= word.to) word.to = q.from;
      // A pause inside «one» word: the word began too early, and what stands before the pause belongs to the word before it.
      else if (q.to - q.from >= inner && word.to - q.to >= least) {
        if (before && word.from - before.to < least) before.to = Math.max(before.to, q.from);
        word.from = q.to;
      }
    }
  });
  // Sound that goes on after a word, or began before it, is the word's own as long as it is short.
  words.forEach((word, i) => {
    const next = words[i + 1], before = words[i - 1];
    const ends = quiet.find((q) => q.from >= word.to - 1e-6), begins = quiet.filter((q) => q.to <= word.from + 1e-6).at(-1);
    if (ends && ends.from - word.to <= drift && (!next || ends.from <= next.from)) word.to = Math.max(word.to, ends.from);
    if (begins && word.from - begins.to <= drift && (!before || begins.to >= before.to)) word.from = Math.min(word.from, begins.to);
    // «communication·s»: after a short dip a crumb of sound, too short to be a sound of its own, is the word's last letter; before it, its first.
    const k = quiet.findIndex((q) => Math.abs(q.from - word.to) < 1e-6), dip = quiet[k], rest = quiet[k + 1];
    if (dip && rest && dip.to - dip.from < inner && rest.from - dip.to < least && (!next || rest.from <= next.from)) word.to = rest.from;
    const m = quiet.findIndex((q) => Math.abs(q.to - word.from) < 1e-6), gap = quiet[m], first = quiet[m - 1];
    if (gap && first && gap.to - gap.from < inner && gap.from - first.to < least && (!before || first.to >= before.to)) word.from = first.to;
    if (before && word.from < before.to) word.from = Math.min(before.to, word.to);
  });
  return words.filter((w) => w.to > w.from);
}

function unitsOf(words: readonly Word[], quiet: readonly Span[], seconds: number, policy: TalkTrimPolicy): Unit[] {
  const least = ms(policy.words.sound_least_ms), units: Unit[] = [];
  for (let i = 0; i <= words.length; i++) {
    let from = words[i - 1]?.to ?? 0;
    const end = words[i]?.from ?? seconds;
    for (const q of [...quiet.filter((s) => s.to > from && s.from < end), { from: end, to: end }]) {
      if (q.from - from >= least) units.push({ from, to: q.from, text: '', sound: true });
      from = Math.max(from, q.to);
    }
    if (words[i]) units.push(words[i]!);
  }
  return units;
}

/** An edge on a picture of the film, between two limits; null when no picture begins there. */
function edge(target: number, low: number, high: number, clock: FilmClock): number | null {
  if (high < low - 1e-9) return null;
  const wanted = Math.min(high, Math.max(low, target));
  if (!clock.frame) return wanted;
  const first = clock.first ?? 0, at = (wanted - first) / clock.frame;
  for (const k of [Math.round(at), Math.floor(at), Math.ceil(at)]) {
    const time = first + k * clock.frame;
    if (time >= low - 1e-9 && time <= high + 1e-9) return time;
  }
  return null;
}

export function planTrim(heard: readonly Word[], quiet: readonly Span[], clock: FilmClock, language: string, policy: TalkTrimPolicy = talkTrimPolicy): TrimPlan {
  const c = policy.cuts, least = ms(c.edge_least_ms), most = ms(c.edge_most_ms), after = ms(c.after_word_ms), before = ms(c.before_word_ms), alone = ms(c.alone_pause_ms), long = ms(c.long_silence_ms);
  const words = settleWords(heard, quiet, policy), units = unitsOf(words, quiet, clock.seconds, policy);
  const fillers = new Set((policy.fillers[language] ?? []).map(bare));
  // «음~~», «어어»: the same letter drawn out is the same filler. A question («뭐?») is none.
  const isFiller = (u: Unit): boolean => !u.sound && !/[?？]/u.test(u.text) && (fillers.has(bare(u.text)) || fillers.has(bare(u.text).replace(/(.)\1+/gu, '$1')));
  const gapBefore = (i: number): number => units[i]!.from - (units[i - 1]?.to ?? 0);
  const gapAfter = (i: number): number => (units[i + 1]?.from ?? clock.seconds) - units[i]!.to;
  const found: Omit<Row, 'n'>[] = [];
  let stuck = 0;
  const add = (why: Why, span: Span | null, text: string, ticked: boolean): boolean => {
    if (!span || span.to - span.from < ms(c.gain_least_ms)) return false;
    found.push({ why, ...span, words: text, ticked });
    return true;
  };
  /** Takes the units i to j away. A long pause beside them has its own row and stays when only they go. */
  const without = (i: number, j: number): Span | null => {
    const a = units[i]!, z = units[j]!, prev = units[i - 1], next = units[j + 1];
    const start = a.sound ? a.to : a.from, end = z.sound ? z.from : z.to; // a sound that is no word may be cut anywhere
    const from = !prev || gapBefore(i) >= long
      ? edge(a.from - before, prev ? Math.max(prev.to + least, a.from - most) : 0, Math.max(0, a.from - (prev ? least : 0)), clock)
      : edge(prev.to + after, prev.to + least, Math.min(prev.to + most, start), clock);
    const to = !next || gapAfter(j) >= long
      ? edge(z.to + after, z.to + (next ? least : 0), next ? Math.min(next.from - least, z.to + most) : clock.seconds, clock)
      : edge(next.from - before, Math.max(next.from - most, end), next.from - least, clock);
    return from !== null && to !== null && to > from ? { from, to } : null;
  };
  const text = (i: number, j: number): string => units.slice(i, j + 1).map((u) => u.text.trim()).filter(Boolean).join(' ');

  for (let i = 0; i <= units.length; i++) {
    // The pause before unit i. Between two units it is quiet: what sounds is a unit itself.
    const prev = units[i - 1], next = units[i], from = prev?.to ?? 0, to = next?.from ?? clock.seconds;
    if (to - from < long || (!prev && !next)) continue;
    const a = prev ? edge(from + after, from + least, from + most, clock) : 0, z = next ? edge(to - before, to - most, to - least, clock) : clock.seconds;
    // Before the first word and after the last one the picture may tell something: only offered.
    if (a !== null && z !== null && z > a) add('silence', { from: a, to: z }, '', !!prev && !!next);
  }
  for (let i = 0; i < units.length; i++) {
    if (!isFiller(units[i]!)) continue;
    let j = i;
    while (units[j + 1] && isFiller(units[j + 1]!)) j++;
    if (!add('filler', without(i, j), text(i, j), gapBefore(i) >= alone && gapAfter(j) >= alone)) stuck += j - i + 1;
    i = j;
  }
  units.forEach((unit, i) => {
    if (unit.sound && (unit.to - unit.from >= long || (gapBefore(i) >= alone && gapAfter(i) >= alone))) add('sound', without(i, i), '', false);
  });
  for (let i = 0; i < units.length; i++) {
    for (let k = Math.min(c.repeat_words_most, units.length - i - 1); k >= 1; k--) {
      const first = units.slice(i, i + k);
      if (first.some((u) => u.sound || isFiller(u))) continue;
      let j = i + k;
      while (units[j] && isFiller(units[j]!)) j++;
      const said = first.map((u) => bare(u.text)).join('');
      let again = '';
      for (let m = j; m < units.length && !units[m]!.sound && again.length < said.length; m++) again += bare(units[m]!.text);
      if (!units[j] || said.length < c.repeat_letters_least || !again.startsWith(said) || units[j]!.from - first[k - 1]!.to < alone) continue;
      // One word said twice may be meant so («정말, 정말 쉬워요»).
      if (add('repeat', without(i, j - 1), text(i, i + k - 1), k > 1)) { i = j - 1; break; }
      if (k > 1) { stuck += 1; i = j - 1; break; }
    }
  }
  const kept = found.length <= c.rows_most ? found : [...found].sort((a, b) => Number(b.ticked) - Number(a.ticked) || (b.to - b.from) - (a.to - a.from)).slice(0, c.rows_most);
  const rows = kept.sort((a, b) => a.from - b.from || a.to - b.to).map((row, i) => ({ n: i + 1, ...row }));
  return { rows, words, stuck, more: found.length - rows.length, seconds: clock.seconds };
}

/** The rows that are cut: the ticked ones, without those struck out and with those added. */
export const chosenRows = (plan: TrimPlan, leave: readonly number[] = [], also: readonly number[] = []): Row[] =>
  plan.rows.filter((row) => !leave.includes(row.n) && (row.ticked || also.includes(row.n)));

/** What stays of the film, in order. */
export function piecesOf(cuts: readonly Span[], clock: FilmClock): Span[] {
  const pieces: Span[] = [], crumb = Math.max(clock.frame * 1.5, 0.02); // not-policy: less than two pictures is no piece
  let at = 0;
  for (const cut of [...cuts].sort((a, b) => a.from - b.from)) {
    if (cut.from - at > crumb) pieces.push({ from: at, to: cut.from });
    at = Math.max(at, cut.to);
  }
  if (clock.seconds - at > crumb) pieces.push({ from: at, to: clock.seconds });
  return pieces;
}
export const lengthOf = (pieces: readonly Span[]): number => pieces.reduce((sum, p) => sum + p.to - p.from, 0);

export interface Cue extends Span { readonly text: string }
/** Subtitles of the words that stay, on the clock of the new film. */
export function cuesOf(words: readonly Word[], pieces: readonly Span[], policy: TalkTrimPolicy = talkTrimPolicy): Cue[] {
  const s = policy.subtitles, cues: { from: number; to: number; text: string }[] = [], total = lengthOf(pieces);
  const wide = (text: string): number => [...text].reduce((sum, ch) => sum + (/[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]/u.test(ch) ? s.letters_most_wide / s.letters_most : 1), 0);
  let open = false, before = 0, said = 0; // `said`: where the last word ended in the old film
  for (const piece of pieces) {
    for (const word of words) {
      const middle = (word.from + word.to) / 2;
      if (middle < piece.from || middle >= piece.to) continue;
      const from = before + Math.max(word.from, piece.from) - piece.from, to = before + Math.min(word.to, piece.to) - piece.from;
      const last = cues.at(-1), text = word.text.trim(), joined = last ? `${last.text} ${text}` : text;
      // After a long pause of the old film a new sentence began, also where the pause is gone.
      const fresh = !!last && word.from - said >= ms(policy.cuts.long_silence_ms) && last.to - last.from >= s.seconds_least;
      if (open && !fresh && last && from - last.to < ms(s.pause_breaks_ms) && to - last.from <= s.seconds_most && wide(joined) <= s.letters_most_wide) { last.text = joined; last.to = to; }
      else cues.push({ from, to, text });
      open = !/[.!?。？！…]["'»”]?$/u.test(text);
      said = word.to;
    }
    before += piece.to - piece.from;
  }
  return cues.map((cue, i) => ({ ...cue, to: Math.min(cue.to + ms(s.linger_ms), cues[i + 1]?.from ?? total, total) }));
}

const fill = (line: string, values: Readonly<Record<string, string | number>>): string => line.replace(/\{(\w+)\}/gu, (whole, key: string) => (key in values ? String(values[key]) : whole));
export const sayTrim = (lang: Lang, key: string, values: Readonly<Record<string, string | number>> = {}, policy: TalkTrimPolicy = talkTrimPolicy): string => fill(String(policy.say[lang][key]), values);
export const problemText = (lang: Lang, problem: string, values: Readonly<Record<string, string | number>> = {}, policy: TalkTrimPolicy = talkTrimPolicy): string => fill(policy.say[lang].problems[problem] ?? policy.say[lang].problems.failed!, values);
const tenths = (seconds: number): string => seconds.toFixed(1);
export function clockText(seconds: number): string {
  const whole = Math.round(seconds * 10), rest = whole % 600, shown = (rest / 10).toFixed(1);
  return `${Math.floor(whole / 600)}:${rest < 100 ? '0' : ''}${shown}`;
}
/** What the film says is shown between quotes on one line: it can neither make a row nor an instruction. */
export const filmWords = (text: string, most = 40): string => { // not-policy: a short quote
  const one = text.replace(/[\s«»`|<>]+/gu, ' ').replace(/[\s.,…]+$/u, '').trim();
  return one.length > most ? `${one.slice(0, most)}…` : one;
};

export type SubtitleWay = 'picture' | 'track' | 'none';
/** The table as the person sees it, with the ticks as they stand. */
export function tableText(plan: TrimPlan, clock: FilmClock, name: string, lang: Lang, subtitles: SubtitleWay, chosen: readonly Row[] = chosenRows(plan), policy: TalkTrimPolicy = talkTrimPolicy): string {
  const now = lengthOf(piecesOf(chosen, clock)), t = (key: string, values?: Readonly<Record<string, string | number>>): string => sayTrim(lang, key, values, policy);
  const less = tenths(plan.seconds - now) + (lang === 'ko' ? '초' : 's');
  const lines = [t(chosen.length ? 'title' : 'title_none', { name: filmWords(name, 60), was: clockText(plan.seconds), now: clockText(now), less, ticked: chosen.length }), '']; // not-policy: a file name
  for (const row of plan.rows) lines.push(`${chosen.includes(row) ? '✓' : '□'} ${rowText(row, lang, policy)}`);
  if (plan.rows.length) lines.push('');
  return [...lines, ...notesOf(plan, lang, subtitles, chosen, policy)].join('\n');
}

function rowText(row: Row, lang: Lang, policy: TalkTrimPolicy): string {
  const words = row.words ? sayTrim(lang, 'quote', { words: filmWords(row.words) }, policy) : '';
  return sayTrim(lang, 'row', { n: row.n, from: clockText(row.from), why: policy.say[lang].why[row.why], words, gain: tenths(row.to - row.from) }, policy);
}

function notesOf(plan: TrimPlan, lang: Lang, subtitles: SubtitleWay, chosen: readonly Row[], policy: TalkTrimPolicy, offered = 'offered'): string[] {
  const lines: string[] = [], t = (key: string, values?: Readonly<Record<string, string | number>>): string => sayTrim(lang, key, values, policy);
  if (plan.rows.some((row) => !chosen.includes(row))) lines.push(t(offered));
  if (plan.stuck) lines.push(t('stuck', { count: plan.stuck }));
  if (plan.more) lines.push(t('more', { count: plan.more }));
  lines.push(t(subtitles === 'picture' ? 'subtitles' : `subtitles_${subtitles}`));
  return lines;
}

/** The same table to press, for a card that can draw it. */
export const tableRows = (plan: TrimPlan, name: string, lang: Lang, subtitles: SubtitleWay, chosen: readonly Row[] = chosenRows(plan), policy: TalkTrimPolicy = talkTrimPolicy): QuestionRows => ({
  lead: sayTrim(lang, 'lead', { name: filmWords(name, 60), was: clockText(plan.seconds) }, policy), // not-policy: a file name
  tally: String(policy.say[lang].tally),
  items: plan.rows.map((row) => ({ id: String(row.n), text: rowText(row, lang, policy), ticked: chosen.includes(row), span: [row.from, row.to] })),
  after: notesOf(plan, lang, subtitles, chosen, policy, 'offered_rows').join('\n'),
});

/** «2, 5 빼고 7 추가», «without 2 and 5, add 7». Numbers alone are left out; null when no number of the table is there. */
export function readNumbers(typed: string, plan: TrimPlan, policy: TalkTrimPolicy = talkTrimPolicy): { leave: number[]; also: number[] } | null {
  const leave: number[] = [], also: number[] = [], known = new Set(plan.rows.map((row) => row.n)), text = typed.toLowerCase();
  const marks = [...policy.numbers.leave.map((word) => ({ word, list: leave })), ...policy.numbers.add.map((word) => ({ word, list: also }))].flatMap(({ word, list }) => {
    const latin = /^[a-z]/u.test(word);
    return [...text.matchAll(new RegExp(latin ? `\\b${word}\\b` : word, 'gu'))].map((m) => ({ at: m.index, list, latin }));
  }).sort((a, b) => a.at - b.at);
  for (const m of text.matchAll(/\d+/gu)) {
    const n = Number(m[0]);
    if (!known.has(n)) return null; // a number that is no row: nothing is guessed
    // Korean says what to do after the numbers, English before them.
    const mark = marks.find((x) => !x.latin && x.at > m.index) ?? marks.filter((x) => x.latin && x.at < m.index).at(-1) ?? marks.find((x) => x.at > m.index);
    (mark?.list ?? leave).push(n);
  }
  return leave.length || also.length ? { leave, also } : null;
}

/** «이 영상에서 군더더기 말을 빼고 자막을 넣어 줘» */
export function trimAsk(line: string, policy: TalkTrimPolicy = talkTrimPolicy): boolean {
  const text = line.toLowerCase();
  const has = (words: readonly string[]): boolean => words.some((w) => (/^[a-z ]+$/u.test(w) ? new RegExp(`\\b${w}s?\\b`, 'u').test(text) : text.includes(w)));
  return text.length <= policy.line.max_chars && has(policy.line.things) && has(policy.line.asks) && !has(policy.line.questions);
}

/** CHAT-SCHEDULE-LINE-ROAD — the one place that says whether a chat line is about a schedule. The first-line draft (no goal card) and
 *  the turn's route pin (the schedule tool, no web search) both ask here. Words: graphs/policies/chat-schedule.yaml `line`. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';

/** set = repeat, day and clock time are all said · when = a time is wanted but not said: ask, never guess. */
export type ScheduleAsk = 'set' | 'when';
export interface ScheduleLineWords {
  readonly max_chars: number; readonly answer_max_chars: number;
  readonly repeats: readonly string[]; readonly days: readonly string[]; readonly vague: readonly string[]; readonly clocks: readonly string[];
  readonly asks: readonly string[]; readonly reasons: readonly string[]; readonly questions: readonly string[]; readonly things: readonly string[]; readonly makes: readonly string[]; readonly yes: readonly string[];
  readonly ask_when: string; readonly propose: string;
}

let loaded: ScheduleLineWords | undefined;
export function scheduleLineWords(): ScheduleLineWords {
  return loaded ??= (parse(readFileSync(join(defaultGraphsDir(), 'policies', 'chat-schedule.yaml'), 'utf8')) as { line: ScheduleLineWords }).line;
}

const plain = (s: string): string => s.toLowerCase().replace(/"[^"]*"|“[^”]*”|「[^」]*」|«[^»]*»/gu, ' ').replace(/\s+/gu, ' ').trim();
/** An English word is matched whole; a Korean word may carry its particle. */
const has = (text: string, words: readonly string[]): boolean => {
  const spaced = ` ${text.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  return words.some((w) => (/^[a-z ]+$/.test(w) ? spaced.includes(` ${w} `) : text.includes(w)));
};
const CLOCK = /(?:^|[^\d])(?:[01]?\d|2[0-4])\s*시(?=에|반|마다|정각|쯤|로|\s|$|[.,!?])|\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\b(?:1[0-2]|[1-9])\s*(?:am|pm|a\.m|p\.m|o'clock)(?=\W|$)|(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)\s*시(?=에|반|마다|정각|쯤|로|\s|$|[.,!?])/iu;
/** «매주 월요일 9시에 하는 회의 …»: the time belongs to the thing, not to the order. */
const TIME_OF_A_THING = /시\s*(?:\d+분|반)?\s*(?:에\s*)?(?:하는|열리는|있는|있을|시작하는|모이는|가는|짜리)/u;
const NOT_AN_ORDER = /^(?:i|we|he|she|they|it|my|our|the|this|that|what|why|how|who|when|where|which|is|are|do|does|did)\b(?!\s+(?:want|need|would like)\b)/iu;

/** «… 앱 하나 만들어 줘», "build me a small app …" */
const makesAThing = (text: string, w: ScheduleLineWords): boolean => {
  const [things, makes] = [w.things.join('|'), w.makes.join('|')];
  return new RegExp(`(?:${things})\\s*(?:을|를|도)?\\s*(?:하나|좀)?\\s*(?:${makes})|\\b(?:${makes})\\s+(?:me\\s+)?(?:an?\\s+|the\\s+)?(?:\\w+\\s+){0,2}(?:${things})\\b`, 'iu').test(text);
};
const saysClock = (text: string, w: ScheduleLineWords): boolean => CLOCK.test(text) || has(text, w.clocks);

export function scheduleAsk(line: string, words: ScheduleLineWords = scheduleLineWords()): ScheduleAsk | undefined {
  const text = plain(line);
  if (!text || text.length > words.max_chars || makesAThing(text, words) || TIME_OF_A_THING.test(text) || has(text, words.questions)) return undefined;
  if (/[가-힣]/u.test(text) ? !has(text, words.asks) : NOT_AN_ORDER.test(text)) return undefined;
  if (has(text, words.repeats)) return has(text, words.days) && saysClock(text, words) ? 'set' : 'when';
  return has(text, words.vague) && !has(text, words.reasons) ? 'when' : undefined;
}

/** The same question for a line inside a conversation: a short answer to «when?» («9시», «응») goes on with the ask before it. */
export function scheduleAskInChat(line: string, before: { readonly asked?: string; readonly answered?: string } = {}, words: ScheduleLineWords = scheduleLineWords()): ScheduleAsk | undefined {
  const own = scheduleAsk(line, words);
  if (own || !before.asked || line.trim().length > words.answer_max_chars) return own;
  if (scheduleAsk(before.asked, words) !== 'when' || makesAThing(plain(line), words)) return undefined;
  const reply = plain(line);
  // «응» counts only when the question before it named a clock time
  const agreed = words.yes.includes(reply.replace(/[.!~,\s]+$/u, '')) && saysClock(plain(before.answered ?? ''), words);
  if (agreed) return 'set';
  if (saysClock(reply, words)) return has(`${plain(before.asked)} ${reply} ${plain(before.answered ?? '')}`, words.days) ? 'set' : 'when';
  return has(reply, [...words.repeats, ...words.days]) ? 'when' : undefined;
}

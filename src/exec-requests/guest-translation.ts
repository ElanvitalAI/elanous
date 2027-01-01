// «… 영어로 옮겨 줘»: one sentence, seen in Korean and in English side by side. One question to the person's own AI; the guest's half must be the guest's own words.
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { NOT_SHOWN, REACH, standsIn, WHO } from './guest-book.js';
import { onlySaid, upTo } from './one-task.js';

export const TRANSLATION_GRAPH = 'guest-translation';
export const TRANSLATION_WAITS = '통역 한 줄';
export const TRANSLATION_STEP = '두 나라 말로 옮기기';
export const NOTHING_TO_TRANSLATE = '옮길 말을 함께 말해 주세요. 예: 만나서 반가워요 를 영어로 옮겨 줘';
const TO = String.raw`(?:영어로|한국어로|한국말로|우리말로|한글로)`;
const WISH = new RegExp(String.raw`(?:\S.*${TO}|^\s*${TO}\s.*\S)\s*(?:좀\s*)?(?:번역|통역|옮겨|바꿔|말|보여|읽어)[^.!?\n]{0,6}(?:주세요|주십시오|줄래요|줄래|줘요|줘|봐)${WHO}[\s.!~?]*$|\S.*영어로\s*(?:뭐야|뭐예요|뭐라고\s*(?:해요|해|하나요|합니까))[\s?]*$|^\s*(?:please\s+)?translate\s+\S.*\b(?:in)?to\s+(?:korean|english)[\s.!?]*$|^\s*how\s+do\s+(?:you|i)\s+say\s+\S.*\bin\s+(?:korean|english)[\s.!?]*$`, 'isu');
/** One sentence to carry over and nothing else: with a second task beside it the planner has to keep both. */
const one = (text: string): boolean => { const words = upTo(text, new RegExp(TO, 'gu')); return onlySaid(words || upTo(text, /번역|통역|옮겨|바꿔|말|보여|읽어/gu)); };
export const translationWish = (text: string): boolean => (WISH.test(text.trim()) && one(text.trim())) || text.trim() === TRANSLATION_WAITS;

const HALF_MOST = 200; // not-policy: a sentence or two on a big screen
const plain = (text: unknown): string => typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim() : '';
export type Both = { readonly ok: true; readonly ko: string; readonly en: string } | { readonly ok: false; readonly say: string };
/** The two halves as they may stand on the wall, or why not. */
export function checkedTranslation(ask: string, read: { readonly verdict?: unknown; readonly ko?: unknown; readonly en?: unknown }): Both {
  const ko = plain(read.ko), en = plain(read.en);
  if (read.verdict === 'empty') return { ok: false, say: NOTHING_TO_TRANSLATE };
  const fits = (text: string): boolean => text !== '' && [...text].length <= HALF_MOST && !REACH.test(text);
  if (read.verdict !== 'yes' || !fits(ko) || !fits(en) || !/[가-힣]/u.test(ko) || /[가-힣]/u.test(en) || !/[a-z]/iu.test(en) || (!standsIn(ask, ko) && !standsIn(ask, en))) return { ok: false, say: NOT_SHOWN };
  return { ok: true, ko, en };
}
/** Kept as two lines of one text, so that every reader of a result can show it. */
export const guestTranslationKeep: InProcessHandler = (ctx) => {
  const input = (ctx.graphInput ?? ctx.input) as { ask?: unknown } | null, ask = typeof input?.ask === 'string' ? input.ask : '';
  const got = checkedTranslation(ask, (ctx.outputs.read ?? {}) as Record<string, unknown>), summary = got.ok ? `${got.ko}\n${got.en}` : got.say;
  return { ok: true, outcome: 'done', result: { ...(got.ok ? { text: summary } : {}), summary } };
};

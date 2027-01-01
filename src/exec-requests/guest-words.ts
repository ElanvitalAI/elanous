// «우리 딸에게 축하 인사 하나 써 줘»: a short greeting for the screen. One question to the AI writes it and says whether everybody may read it.
// What is fine stands on the screen at once; what is doubtful the host reads first, on a device of his own; the rules here count more than the AI.
import { readCanDo } from '../device-door/can-do.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { NOT_SHOWN, REACH } from './guest-book.js';
import { nothingElse, oneInEnglish, upTo } from './one-task.js';
import type { GraphWish, WishAt } from './plain-wishes.js';

export const GUEST_WORDS_GRAPH = 'guest-words';
export const WORDS_WAIT = '짧은 인사말';
export const WORDS_STEP = '쓰고 읽어 보기';
const WORDS_MOST = 200; // not-policy: a sentence or two on a big screen
const COMPANY = /주식회사|유한회사|\(주\)|㈜|(?:재단|사단|의료|학교|세무|회계|법무|영농)\s*법인|(?<![가-힣])법인(?=\s|$)|\b(?:inc|corp|ltd|llc|incorporated|corporation)\b/iu;
/** «Thank you for your company» is a greeting; only a name before the word makes it a company. */
const COMPANY_NAME = /\b\p{Lu}[\p{L}&-]*\s+(?:Company|Co\.|Limited)(?!\p{L})/u;
/** A street without a number: a district and its street, or a name before the word. «앞으로 꽃길만 걸으세요» and «the road ahead» are none. */
const STREET = /(?:특별|광역|자치)(?:시(?!간)|도(?=\s|$))|[가-힣]{1,3}(?<![친식누입출지가연요축야농배탁당])구\s+[가-힣]{1,8}(?:로|길|동)(?:\s|$|[.,!]|에서|에|의|입니다|이에요|예요)|\b\p{Lu}\p{Ll}+\s+(?:Street|St\.|Road|Rd\.|Avenue|Ave\.|Boulevard|Blvd\.?)(?!\p{L})/u;
/** What is asked for is a greeting itself, not a sign, a card to print or a letter to send. */
const GREETING = /(?:인사|환영|축하|덕담|감사|응원)\s*(?:말씀|말|글|문구|인사|한마디|한\s*줄)|인사(?=[를을\s])|덕담|\b(?:greeting|welcome (?:message|note|line|words)|congratulations?|birthday wish)\b/iu;
const WRITE = /(?:써|적어|지어|만들어|해)\s*(?:주|줘|줄|봐)/gu;
const OTHER = /방명록|건배|그림|그려|영어로|일본어로|중국어로|번역|통역|편지|메일|문자|카드|포스터|간판|안내문|보내|연설|\b(?:guest\s*book|toast|draw|poster|card|letter|send|e-?mail|sign|speech|translate)\b/iu;

/** Only while guests are here and only for what is said to a device: on an ordinary day a short text stays with the person (short-text). */
export const guestWordsHere = (at: WishAt): boolean => !!at.root && at.from === 'device' && !!readCanDo(at.root).guests;
export function guestWordsWish(text: string, at: WishAt): boolean {
  const said = text.trim(); if (!GREETING.test(said) || OTHER.test(said) || !guestWordsHere(at)) return false;
  if (/[가-힣]/u.test(said)) { const words = upTo(said, WRITE); return words !== said && nothingElse(words); }
  return /\b(?:write|make|compose|say)\b/iu.test(said) && oneInEnglish(said);
}
export const guestWords: GraphWish = { rank: 50, wish: guestWordsWish, graphId: GUEST_WORDS_GRAPH, seat: 'CMO', title: '짧은 인사말 쓰기' };

/** May these words stand on a wall at all? Whoever said yes, the AI or the host. */
export const mayStand = (text: string): boolean => text !== '' && [...text].length <= WORDS_MOST && !/\p{N}/u.test(text) && !REACH.test(text) && !COMPANY.test(text) && !COMPANY_NAME.test(text) && !STREET.test(text);
export function checkedGuestWords(read: { readonly verdict?: unknown; readonly text?: unknown }): { readonly outcome: 'done' | 'ask' | 'no'; readonly text: string } {
  const text = typeof read.text === 'string' ? read.text.replace(/\s+/gu, ' ').trim() : '';
  return (read.verdict === 'yes' || read.verdict === 'ask') && mayStand(text) ? { outcome: read.verdict === 'yes' ? 'done' : 'ask', text } : { outcome: 'no', text: '' };
}
/** A refusal ends the wish with a kind line and leaves no trace of the words. The words for the host are the result of this step, so that he reads what would stand there. */
export const guestWordsCheck: InProcessHandler = (ctx) => {
  const got = checkedGuestWords((ctx.outputs.write ?? {}) as Record<string, unknown>);
  return got.outcome === 'no' ? { ok: true, outcome: 'done', result: { summary: NOT_SHOWN } } : { ok: true, outcome: got.outcome, result: { text: got.text, summary: got.text } };
};

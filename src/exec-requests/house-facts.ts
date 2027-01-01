// What every guest asks: where is the toilet, where to park, when does it end. The host writes the answers beforehand, one line each:
//   화장실, toilet, restroom | 복도 끝 왼쪽이에요. At the end of the hall, on the left.
// They are said at once, with no AI and also without the internet. A line that may hold a secret is not used, and only that line.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../debug/secret-redaction.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { AnswerWish } from './plain-wishes.js';

export interface HouseFact { readonly keys: readonly string[]; readonly answer: string }
export interface HouseFacts { readonly facts: readonly HouseFact[]; /** Lines that are not used: their numbers, never their words. */ readonly secret: readonly number[]; readonly unread: readonly number[] }
export const houseFactsFile = (root: string): string => join(root, 'house-facts.txt');
const SECRET = /비밀\s*번호|비번|암호|패스워드|인증\s*번호|출입\s*번호|전화\s*번호|연락처|pass\s*(?:word|code)|passwd|secret|\bpin\b|api[\s_-]*key|(?:\+?\d[\s().-]*){7,}/iu;
const ANSWER_MOST = 200; // not-policy: what a screen can say large

export function readHouseFacts(root: string): HouseFacts {
  let text = '';
  try { text = readFileSync(houseFactsFile(root), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const facts: HouseFact[] = [], secret: number[] = [], unread: number[] = [];
  text.replace(/^\uFEFF/u, '').split(/\r?\n/u).forEach((line, i) => {
    if (!line.trim() || line.trimStart().startsWith('#')) return;
    if (SECRET.test(line) || redactSecretText(line) !== line) { secret.push(i + 1); return; }
    const at = line.indexOf('|'), keys = line.slice(0, Math.max(at, 0)).split(',').map(plain).filter(Boolean), answer = line.slice(at + 1).trim();
    if (at < 0 || !keys.length || !answer || /_{2,}/u.test(answer) /* a gap nobody filled in */ || [...answer].length > ANSWER_MOST) unread.push(i + 1); else facts.push({ keys, answer });
  });
  return { facts, secret, unread };
}

const plain = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[«»"“”'’]/gu, '').replace(/\s+/gu, ' ').replace(/[\s?？.!。~]+$/u, '').trim();
/** What comes after the subject when somebody asks: «이 어디에 있어요», «몇 시까지예요», «있나요». */
const ASKED = /어디|어느|언제|몇|뭐|무엇|무슨|어떻게|얼마|(?:있어요|있나요|있습니까|있죠|있을까요|되나요|돼요|될까요|가능해요|가능한가요|알려\s*(?:줘|줘요|주세요|주실래요))$/u;
const ASKED_IN_ENGLISH = /^(?:excuse me,?\s+)?(?:where|when|what|which|how|is there|are there|do you have|can i|may i|could i)\b/u;
/** Something is to be made of it: that is another wish. */
const MADE = /그려|그림|써\s*(?:줘|주)|적어|지어|만들|남겨|옮겨|번역|통역|방명록|건배|보내|영어로|일본어로|중국어로|\b(?:draw|write|make|translate|send|paint|picture|guest\s*book|toast)\b/u;
const BEFORE_MOST = 14, AFTER_MOST = 24; // not-policy: «저기요 제일 가까운 화장실이 어디에 있어요» is a question; a long sentence is something else

/** The answer of the host, when the sentence is one question about something he wrote down. */
export function houseFact(text: string, root: string): string | null {
  const said = plain(text); if (!said || /[?？.!。\n]/u.test(said) || MADE.test(said)) return null;
  let best = '', answer: string | null = null;
  for (const fact of readHouseFacts(root).facts) for (const key of fact.keys) if (key.length > best.length && asks(said, key)) { best = key; answer = fact.answer; }
  return answer;
}
function asks(said: string, key: string): boolean {
  if (said.replaceAll(' ', '') === key.replaceAll(' ', '')) return true;
  for (let at = said.indexOf(key); at >= 0; at = said.indexOf(key, at + 1)) {
    const before = said.slice(0, at), after = said.slice(at + key.length);
    if (/[\p{L}\p{N}]$/u.test(before)) continue; // in the middle of another word
    if (/^[a-z]/u.test(key)) { if (!/^[a-z]/u.test(after) && ASKED_IN_ENGLISH.test(said)) return true; continue; }
    if (before.length <= BEFORE_MOST && after.length <= AFTER_MOST && /^(?:은|는|이|가|을|를|도|에|에는|엔|에서|까지|이랑|랑)?(?:\s|어디|언제|몇|$)/u.test(after) && ASKED.test(after)) return true;
  }
  return false;
}

export const houseFacts: AnswerWish = { rank: 1, seat: 'COO', title: '집 안내', answer: (text, at) => houseFact(text, at.root ?? effectiveInstanceRoot()) };

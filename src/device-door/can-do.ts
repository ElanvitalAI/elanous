// What to say of a wish that nobody can do: a kind line that names what works right now. One small file holds that list, so that every system in a room says the same.
import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BYE_JA_ZH, JA_ZH, KIND_JA_ZH, language } from './can-do-ja-zh.js';

export interface CanDo { readonly ko: readonly string[]; readonly en: readonly string[]; readonly ja?: readonly string[]; readonly zh?: readonly string[]; /** Strangers speak here today: a sentence stays off every screen until it was read. */ readonly guests?: boolean }
/** Without a file: what Elanous itself does for whoever stands in front of a screen. */
const OWN: CanDo = { ko: ['짧은 글', '그림', '방명록'], en: ['a short text', 'a drawing', 'the guest book'] };
export const canDoFile = (root: string): string => join(root, 'device-door', 'can-do.json');
/** Written by `eln guests on`, taken away by `eln guests off`: while it stands, a guest day is not over. */
export const guestDayBefore = (root: string): string => join(root, 'device-door', 'guest-day-before.json');
/** Does a guest day still stand open? Only «there is no such file» is a no: what cannot be looked at may be there. */
export function guestDayStands(root: string): boolean {
  try { lstatSync(guestDayBefore(root)); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
}
const NAMES_MOST = 4, NAME_MOST = 24; // not-policy: one line that is read from across a room
export const names = (list: unknown): string[] => Array.isArray(list) ? list.filter((n): n is string => typeof n === 'string' && n.trim() !== '' && n.length <= NAME_MOST).map((n) => n.trim()).slice(0, NAMES_MOST) : [];

/** The one place that opens the file: what stands in it · no such file, as on every computer that never had guests · there, but not readable. */
type Kept = { readonly value: Readonly<Record<string, unknown>>; readonly othersMayWrite: boolean } | 'no-file' | 'unreadable';
function kept(root: string): Kept {
  let fd: number;
  try { fd = openSync(canDoFile(root), 'r'); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'no-file' : 'unreadable'; }
  try {
    const value: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 'unreadable';
    return { value: value as Record<string, unknown>, othersMayWrite: process.platform !== 'win32' && (fstatSync(fd).mode & 0o022) !== 0 };
  } catch { return 'unreadable'; } finally { closeSync(fd); }
}

export type GuestsNow = 'here' | 'none' | 'unknown';
/** Are guests here today? `eln guests` and whoever must not act for a guest ask this one. No file, or one that says nothing of guests = none.
 *  A file that cannot be read, or that others may write, says nothing that can be relied on. */
export const guestsNow = (root: string): GuestsNow => saidOf(kept(root));
/** The same, for whoever shows or hides: a file that is gone, or says nothing, while the guest day was never ended is not a no. */
export function guestsOrUnknown(root: string): GuestsNow { const now = guestsNow(root); return now === 'none' && guestDayStands(root) ? 'unknown' : now; }
function saidOf(file: Kept): GuestsNow {
  if (file === 'no-file') return 'none';
  if (file === 'unreadable') return 'unknown';
  if (file.value.guests === true) return 'here';
  return file.othersMayWrite || ('guests' in file.value && file.value.guests !== false) ? 'unknown' : 'none';
}

/** Explicit Korean offers for a readiness check; absent is the legacy default. */
export function offeredKorean(root: string): readonly string[] | undefined {
  const file = kept(root);
  return typeof file !== 'string' && Array.isArray(file.value.ko) ? names(file.value.ko) : undefined;
}

/** The graphs the owner offers to guests, by id. No file, no list, or a file that others may write offers none. */
export function offeredGraphs(root: string): readonly string[] {
  const file = kept(root);
  if (typeof file === 'string' || file.othersMayWrite || !Array.isArray(file.value.graphs)) return [];
  return file.value.graphs.filter((id): id is string => typeof id === 'string');
}
/** What `eln guests on` offers when the owner's file has no list of its own: what Elanous itself does for a guest (graphs/home). */
export const HOME_GRAPHS: readonly string[] = ['short-text', 'guest-book', 'guest-drawing', 'guest-posters', 'guest-toast', 'guest-translation', 'guest-words'];

/** For the wall, the door and the notice of lost screens a file that cannot be relied on counts as a day with guests, and so does one that is gone or says nothing
 *  while the guest day was never ended: hiding too much for an hour is mended, showing too much is not. */
export function readCanDo(root: string): CanDo {
  const file = kept(root), guests = saidOf(file) === 'none' && !guestDayStands(root) ? {} : { guests: true };
  if (typeof file === 'string') return { ...OWN, ...guests };
  const ko = names(file.value.ko), en = names(file.value.en);
  const ja = names(file.value.ja), zh = names(file.value.zh);
  return { ...(ko.length && en.length ? { ko, en } : OWN), ...(ja.length ? { ja } : {}), ...(zh.length ? { zh } : {}), ...guests };
}
/** «이나» after a closing consonant, «나» after an open syllable; other letters are taken as open. */
const or = (word: string): string => { const code = word.codePointAt(word.length - 1)! - 0xac00; return `${word}${code >= 0 && code < 11_172 && code % 28 ? '이나' : '나'}`; }; // 출처: the order of Hangul syllables in Unicode
const about = (word: string): string => { const code = word.codePointAt(word.length - 1)! - 0xac00; return `${word}${code >= 0 && code < 11_172 && code % 28 === 0 ? '는' : '은'}`; };
/** Only a kind word, nothing to do: «Congratulations!», «개소식 축하해요». */
const KIND = /^[\s\p{P}\p{S}]*(?:(?:(?:(?:many|warm|warmest|big|huge|hearty|my|our)\s+)*(?:congratulations|congrats)(?:\s+(?:again|(?:to\s+)?(?:you|all|everyone|you\s+all)|on\s+(?:your|the)\s+(?:new\s+)?(?:office|opening|grand\s+opening)))?|(?:(?:정말|진심으로|너무|다시\s?한번|개소식(?:을|도)?|개업(?:을|도)?|오픈(?:을|도)?)\s*)*축하(?:해요?|합니다|드려요|드립니다|드리고\s?싶어요))[\s\p{P}\p{S}]*)+$/iu;
/** Only a thank-you or a goodbye: «고마워요», «잘 놀다 갑니다. 감사합니다!», «Thank you, good night». */
const BYE = /^[\s\p{P}\p{S}]*(?:(?:(?:정말|너무|진심으로|오늘)\s*)*(?:고마워요?|고맙습니다|감사해요|감사합니다|감사했습니다|즐거웠(?:어요|습니다)|(?:잘|재미있게)\s?(?:놀다|있다|보고)\s?(?:가요|갑니다)|안녕히\s?계세요|수고하세요)|(?:many\s+)?thanks(?:\s+(?:a\s+lot|so\s+much))?|thank\s+you(?:\s+(?:so|very)\s+much)?|good\s?(?:bye|night)|bye(?:\s?bye)?)[\s\p{P}\p{S}]*(?:(?:고마워요?|고맙습니다|감사합니다|안녕히\s?계세요|good\s?(?:bye|night)|bye)[\s\p{P}\p{S}]*)*$/iu;
export const onlyKind = (ask: string): boolean => KIND.test(ask) || BYE.test(ask) || KIND_JA_ZH.test(ask) || BYE_JA_ZH.test(ask);
export const THANKS = '축하해 주셔서 고맙습니다. Thank you so much.', COME_AGAIN = '와 주셔서 저희가 고맙습니다. Thank you for coming.';
export function notYet(ask: string, can: CanDo): string {
  const lang = language(ask);
  if ((lang === 'ja' || lang === 'zh') && KIND_JA_ZH.test(ask)) return JA_ZH[lang].thanks;
  if ((lang === 'ja' || lang === 'zh') && BYE_JA_ZH.test(ask)) return JA_ZH[lang].bye;
  if (KIND.test(ask)) return THANKS; if (BYE.test(ask)) return COME_AGAIN;
  if (lang === 'ja' || lang === 'zh') { const words = can[lang]?.length ? can[lang]! : JA_ZH[lang].names; return `${JA_ZH[lang].notYet} ${words.join(JA_ZH[lang].join)}${JA_ZH[lang].can}`; }
  if (lang === 'ko') { const [first, ...rest] = can.ko, last = rest.at(-1); return `그건 아직 못 해 드려요. ${last ? `${or(first!)} ${[...rest.slice(0, -1), about(last)].join(', ')}` : about(first!)} 바로 해 드릴게요.`; }
  const all = can.en.length > 1 ? `${can.en.slice(0, -1).join(', ')} or ${can.en.at(-1)}` : can.en[0]!;
  return `I can't do that one yet. ${all[0]!.toUpperCase()}${all.slice(1)} I can do right away.`;
}

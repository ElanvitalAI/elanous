// SPOKEN-SHORT-ANSWERS — who spoke to the chat is answered aloud, in one or two short sentences, by the voice of this computer.
// Observation: every line that is said, held back or cut short leaves a `voice.spoken` row with its reason, never its words.
// Judgment: only a message that was spoken (`rememberSpoken`), only what may be heard by others in the room, one line at a time.
// Recovery: a voice that does not start or end is given up; the answer is on the screen in any case.
import { useSyncExternalStore } from 'react';
import { redactSecretText } from '../../../../src/debug/secret-redaction';
import { debugLog } from '@/lib/debug';
import { isKorean, screenWords } from '@/lib/screen-words';

const HEARD_AT_ONCE = 2; // not-policy: «one or two short sentences»
const LONGEST = 160; // not-policy: more letters than this is reading out, not answering
const SWITCH = 'elanous.voice.spoken.off', ASKED = 'elanous.voice.spoken.chats', KEPT = 50; // not-policy: a bound on what this device keeps

const read = (key: string): string | null => { try { return window.localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null): void => { try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* this page only */ } };

// ---- the one switch

const listeners = new Set<() => void>();
const changed = (): void => { for (const run of listeners) run(); };
const follow = (run: () => void) => { listeners.add(run); return () => { listeners.delete(run); }; };
export const spokenOn = (): boolean => read(SWITCH) !== '1';
export function setSpokenOn(on: boolean): void { write(SWITCH, on ? null : '1'); if (!on) stopSpeaking('switched-off'); changed(); }
export const useSpokenOn = (): boolean => useSyncExternalStore(follow, spokenOn, () => true);

// ---- which messages were spoken

const marks: string[] = [];
/** Called once with the exact text of a spoken message, just before it is sent. */
export function rememberSpoken(text: string): void { marks.push(text.trim()); if (marks.length > KEPT) marks.shift(); }
export function takeSpoken(text: string): boolean {
  const at = marks.indexOf(text.trim());
  if (at < 0) return false;
  marks.splice(at, 1);
  return true;
}

const chats = (): string[] => { try { const kept: unknown = JSON.parse(read(ASKED) ?? '[]'); return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : []; } catch { return []; } };
/** The last message of this chat was spoken (or typed): work it started may end hours later, after a reload. */
export function chatWasSpokenTo(sessionId: string | null | undefined, spoken: boolean): void {
  if (!sessionId) return;
  const others = chats().filter((id) => id !== sessionId);
  write(ASKED, JSON.stringify(spoken ? [...others, sessionId].slice(-KEPT) : others));
}
export function spokenChatOf(url: string): string | null {
  const id = new URL(url, 'http://here').searchParams.get('session');
  return id && chats().includes(id) ? id : null;
}

// ---- what may be heard

const CODE_WORD = /인증\s*번호|비밀\s*번호|암호|보안\s*코드|주민\s*등록|계좌|카드\s*번호|\b(?:pass(?:word|code|phrase)|otp|pin|cvc|cvv|secret|token|api key|verification code|security code|one[- ]time code)\b/i;
/** Not for a room: a secret, a code, an account, a phone number, an address of mail. */
function isPrivate(sentence: string): boolean {
  return redactSecretText(sentence) !== sentence || (CODE_WORD.test(sentence) && /\d{3}|[:：=]/.test(sentence)) || /\d[\d\- ]{4,}\d/.test(sentence.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '')) || /\S@\S+\.\S/.test(sentence);
}

/** The first one or two sentences of an answer, as they are said. null: nothing in it is fit to be said. */
export function spokenLine(answer: string): string | null {
  const first = answer.replace(/```[\s\S]*?(?:```|$)/g, '\n\n').replace(/<!--[\s\S]*?-->/g, '').split(/\n\s*\n/).map((part) => part.split('\n')
    .filter((line) => !/^\s*(?:#{1,6}\s|\||>|!\[|[-=*_]{3,}\s*$)/.test(line)).join(' ').trim()).find((part) => /[\p{L}\p{N}]/u.test(part));
  if (!first) return null;
  const plain = first.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').replace(/[*_`~]+/g, '')
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, '').replace(/\s+/g, ' ').trim();
  const sentences = plain.split(/(?<=[.!?。！？…])\s+/).slice(0, HEARD_AT_ONCE);
  let said = '';
  for (const sentence of sentences) {
    // A private sentence ends it: what follows would hang in the air.
    if (isPrivate(sentence) || said.length + sentence.length > LONGEST) break;
    said = said ? `${said} ${sentence}` : sentence;
  }
  return said || null;
}

/** A notice is said in its own words: what it does not show is not heard either. */
export function noticeSentence(lines: { readonly title: string; readonly body: string }): string {
  const body = lines.body && !isPrivate(lines.body) && lines.body.length <= LONGEST ? lines.body : '';
  return body ? `${lines.title}. ${body}` : `${lines.title}.`;
}

// ---- saying it

type Voice = Pick<SpeechSynthesisVoice, 'lang' | 'localService'>;
const languageOf = (text: string): string => /\p{Script=Hangul}/u.test(text) ? 'ko' : /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja' : 'en';
/** Only a voice that lives on this computer: a browser's network voice would send the words away. */
export function voiceFor<One extends Voice>(text: string, voices: readonly One[]): One | null {
  const language = languageOf(text);
  return voices.find((voice) => voice.localService && voice.lang.toLowerCase().split(/[-_]/)[0] === language) ?? null;
}

/** The microphone is open: the chat's own, or «look at this» while it listens. */
const personSpeaks = (): boolean => document.documentElement.dataset.elanousLooking === 'listening'
  || !!document.querySelector('[data-elanous-dictation] [aria-pressed="true"]');

interface Line { readonly text: string; readonly why: 'answer' | 'notice'; readonly at: number }
const WAIT_MS = 250, STALE_MS = 60_000, START_MS = 5_000, LETTER_MS = 300, QUEUE = 3; // not-policy: the pace of a voice, not of the product
let queue: Line[] = [], now: { line: Line; end: () => void } | null = null, waiting: ReturnType<typeof setTimeout> | undefined, listensOn: Window | null = null;
const row = (what: string, line: Line, more: Record<string, unknown> = {}): void => debugLog('voice.spoken', { what, why: line.why, letters: line.text.length, ...more });

export const useSpeaking = (): boolean => useSyncExternalStore(follow, () => now !== null, () => false);

/** Everything ends at once, also what still waits. */
export function stopSpeaking(reason: string): void {
  if (waiting !== undefined) { clearTimeout(waiting); waiting = undefined; }
  const cut = now;
  queue = [];
  if (!cut) return;
  row('stopped', cut.line, { reason });
  cut.end();
  window.speechSynthesis.cancel();
}

/** A key, the microphone or «look at this» ends it. Listens only from the first spoken line on. */
function listen(): void {
  if (listensOn === window) return;
  listensOn = window;
  window.addEventListener('keydown', () => stopSpeaking('key'), { capture: true });
  window.addEventListener('elanous:look', () => stopSpeaking('person-speaks'));
  window.addEventListener('pointerdown', (event) => { if (event.target instanceof Element && event.target.closest('[data-elanous-dictation]')) stopSpeaking('person-speaks'); }, { capture: true });
  window.addEventListener('pagehide', () => stopSpeaking('page-left'));
}

function next(): void {
  waiting = undefined;
  if (now) return;
  const line = queue[0];
  if (!line) return;
  if (Date.now() - line.at > STALE_MS) { queue.shift(); row('dropped', line, { reason: 'late' }); next(); return; }
  const voices = window.speechSynthesis.getVoices();
  // The list of voices comes a moment after the first question for it.
  if (personSpeaks() || (!voices.length && Date.now() - line.at < START_MS)) {
    waiting = setTimeout(next, WAIT_MS); // wait-reason: the person is speaking, or the voices are still being listed
    return;
  }
  queue.shift();
  const voice = voiceFor(line.text, voices);
  if (!voice) { row('dropped', line, { reason: 'no-voice-here' }); next(); return; }
  const said = new SpeechSynthesisUtterance(line.text);
  said.voice = voice; said.lang = voice.lang;
  let guard: ReturnType<typeof setTimeout> | undefined;
  const end = (): void => { if (now?.end !== end) return; clearTimeout(guard); now = null; changed(); };
  const over = (what: string, reason?: string): void => { if (now?.end !== end) return; row(what, line, reason ? { reason } : {}); end(); next(); };
  const giveUp = (reason: string) => (): void => { if (now?.end !== end) return; row('dropped', line, { reason }); end(); window.speechSynthesis.cancel(); next(); };
  now = { line, end };
  guard = setTimeout(giveUp('no-sound'), START_MS); // wait-reason: a computer without a sound device never says that it began
  said.onstart = () => { if (now?.end !== end) return; clearTimeout(guard); row('began', line); guard = setTimeout(giveUp('never-ended'), START_MS + line.text.length * LETTER_MS); }; // wait-reason: some voices never say that they ended
  said.onend = () => over('said');
  said.onerror = (event) => over('dropped', event.error);
  changed();
  window.speechSynthesis.speak(said);
}

function say(text: string, why: Line['why']): void {
  if (typeof window === 'undefined' || !window.speechSynthesis) return;
  listen();
  queue.push({ text, why, at: Date.now() });
  if (queue.length > QUEUE) queue.shift();
  if (waiting === undefined) next();
}

// ---- when

export interface Hands { readonly locked?: () => Promise<boolean | null> }
const hands = (): Hands => (window as { elanousNotice?: Hands }).elanousNotice ?? {};
let quiet: boolean | null = null;
/** The notice door's own answer. Until it has answered, it counts as quiet. */
export function quietNow(is: boolean | undefined): void { quiet = is ?? null; }
/** null = this place cannot tell. */
const locked = async (): Promise<boolean | null> => await hands().locked?.().catch(() => null) ?? null;
const inFront = (): boolean => document.visibilityState === 'visible' && document.hasFocus();
const NOT_TWICE_MS = 15_000; // not-policy: an answer that was heard is not told again as «the answer is ready»
const AWAKE_MS = 5 * 60_000; // not-policy: who spoke a question so short ago is awake, whatever the clock says
const heard = new Map<string, number>();

/** The answer to a spoken message has ended; null = it could not be finished. */
export async function answerSpoken(sessionId: string | null | undefined, message: { readonly text?: string; readonly finalTextStart?: number; readonly incomplete?: boolean } | null, askedAt: number): Promise<void> {
  // Away from the chat the notice says that it ended.
  if (!spokenOn() || (quiet !== false && Date.now() - askedAt > AWAKE_MS) || !inFront() || await locked() === true) return;
  if (sessionId) heard.set(sessionId, Date.now());
  const failed = !message || message.incomplete === true, line = failed ? null : spokenLine((message.text ?? '').slice(message.finalTextStart ?? 0));
  say(line ?? screenWords(failed ? 'I could not finish the answer.' : 'The answer is on the screen.', isKorean(navigator.language)), 'answer');
}

/** The notice door gave this page something to show. */
export async function noticeSpoken(notice: { readonly url: string; readonly kind: string }, lines: { readonly title: string; readonly body: string }): Promise<void> {
  const chat = spokenChatOf(notice.url);
  if (!chat || !spokenOn() || quiet !== false) return;
  if (notice.kind.startsWith('answer_') && Date.now() - (heard.get(chat) ?? 0) < NOT_TWICE_MS) return;
  // Behind other windows only a computer that says it is not locked may speak.
  const shut = await locked();
  if (shut === true || (shut === null && !inFront())) return;
  say(noticeSentence(lines), 'notice');
}

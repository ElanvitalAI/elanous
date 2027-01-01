// «건배사 하나 해 줘»: a toast that many members really write together, on one blackboard: each a few words from a place of its own, all at once, then one who has read them all closes with a line.
// A member is one question of its own to the person's AI. The number on a screen is the number of members who really answered.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { plainWhy } from './ask-model.js';
import { REACH, WHO } from './guest-book.js';
import { nothingElse, oneInEnglish, upTo } from './one-task.js';
import { toastFitsLanguage, toastLanguage, toastPack, type ToastLanguage } from './toast-languages.js';

export const TOAST_GRAPH = 'guest-toast';
export const TOAST_WAITS = '건배사 한 줄';
export const TOAST_STEP = '한마디씩 모아 쓰기';
const TOPIC = String.raw`(?:건배사|건배\s?제의|건배할\s*때\s*할\s*말)`, PLEASE = String.raw`\s*(?:주세요|주십시오|줄래요|줄래|줘요|줘|해요|드려요)`;
const WISH = new RegExp(String.raw`${TOPIC}(?:를|을|도)?\s*(?:(?:하나만?|한\s?줄|한마디|좀|같이|함께|다\s?같이)\s*)*(?:더요?|부탁(?:해요|합니다|드려요|드립니다|해)|해${PLEASE})${WHO}[\s.!~?]*$|${TOPIC}.{0,24}(?:지어|써|적어|만들어)${PLEASE}${WHO}[\s.!~?]*$|^\s*(?:please\s+)?(?:make|write|give\s+us|propose)\s+(?:us\s+)?(?:a|the)\s+toast\b.{0,60}$|^\s*[^。！？\n]{0,24}(?:乾杯(?:の挨拶|のスピーチ|の一言)|祝酒[词辞]|敬酒[词辞])[^。！？\n]{0,24}[。！？!?\s]*$`, 'isu');
const ASKED = new RegExp(String.raw`(?:지어|써|적어|만들어|해)${PLEASE}|부탁|더요?[\s.!~?]*$`, 'gu');
/** A toast and nothing else: with a second task beside it the planner has to keep both. */
export const toastWish = (text: string): boolean => (WISH.test(text.trim()) && nothingElse(upTo(text.trim(), ASKED)) && oneInEnglish(text)) || text.trim() === TOAST_WAITS;

const MEMBER_COUNT = 12; // not-policy: twelve places give twelve different thoughts; more members only repeat them. 출처: 50 members at once gave 10 different lines, measured 2026-12-29
const MEMBER_SECONDS = 20; // not-policy: nobody waits longer with a glass in the hand
const FEWEST = 4, ENOUGH = 8, LAST_CALL_MS = 3000; // not-policy: fewer than four are no toast of many; with eight the others have three more seconds

export interface Toast { readonly voices: readonly string[]; readonly closing: string }
const safeRun = (runId: string): string => runId.replace(/[^\w-]/gu, '');
const toastFile = (root: string, runId: string): string => join(root, 'toasts', `${safeRun(runId)}.json`);
/** What has been written so far; empty before the first word. */
export function readToast(root: string, runId: string): Toast {
  try { const read = JSON.parse(readFileSync(toastFile(root, runId), 'utf8')) as Toast; return { voices: read.voices.map(String), closing: String(read.closing) }; } catch { return { voices: [], closing: '' }; }
}
function keep(root: string, runId: string, toast: Toast): void {
  const file = toastFile(root, runId), next = `${file}.next`; mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(next, JSON.stringify(toast), { mode: 0o600 }); renameSync(next, file); // a screen never reads half a file
}
const fit = (text: unknown, most: number, lang: ToastLanguage): string => { const words = typeof text === 'string' ? text.replace(/[\s"«»“”]+/gu, ' ').trim() : ''; return words && [...words].length <= most && !REACH.test(words) && toastFitsLanguage(words, lang) ? words : ''; };

export const guestToastWrite = (call?: (prompt: string) => Promise<string>, /** What a guest hears when no AI writes one. */ prepared?: () => string): InProcessHandler => async (ctx) => {
  const input = (ctx.graphInput ?? ctx.input) as { ask?: unknown } | null, ask = typeof input?.ask === 'string' ? input.ask.slice(0, 300) : '';
  if (!call) return { ok: false, outcome: 'fail', error: '글을 쓸 AI 가 연결되어 있지 않습니다' };
  const lang = toastLanguage(ask), pack = toastPack(lang);
  const root = ctx.stateRoot ?? effectiveInstanceRoot(), voices: string[] = [];
  let lastCall = (): void => {}, why: string | undefined;
  const over = new Promise<string>((done) => { lastCall = () => { setTimeout(() => done(''), LAST_CALL_MS); }; }); // wait-reason: who is nearly ready still gets in
  const member = async (task: string, most: number, early: readonly Promise<string>[]): Promise<string> => {
    let late: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<string>((done) => { late = setTimeout(() => done(''), MEMBER_SECONDS * 1000); }); // wait-reason: one slow member never keeps the others waiting
    const text = await Promise.race([call(pack.question(task, ask, voices)).catch((error) => { why ??= plainWhy(String(error)); return ''; }), slow, ...early]).finally(() => clearTimeout(late));
    try { return fit((JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as { answer?: unknown }).answer, most, lang); } catch { return ''; } // no words: this member is not counted
  };
  // The blackboard way of the six ways, with one table: every piece may start at once, the closing line waits for all of them. The full board
  // (src/kit/union-spec) brings the grid of headquarters with it, and that must not be in the app of a customer.
  await Promise.all(pack.places.map(async (place) => {
    const said = await member(pack.memberTask(place), pack.wordsMost, [over]);
    if (!said || voices.includes(said)) return;
    voices.push(said); keep(root, ctx.runId, { voices, closing: '' });
    if (voices.length === ENOUGH) lastCall();
  }));
  const closing = voices.length < FEWEST ? '' : await member(pack.closingTask, pack.closingMost, []);
  if (!closing && prepared) { const text = pack.prepared ?? prepared(); keep(root, ctx.runId, { voices: [], closing: text }); return { ok: true, outcome: 'done', result: { text, summary: text }, evidence: { members: MEMBER_COUNT, answered: voices.length, prepared: true } }; }
  if (!closing) return { ok: false, outcome: 'fail', error: why ?? pack.notFinished(voices.length) };
  keep(root, ctx.runId, { voices, closing });
  return { ok: true, outcome: 'done', result: { text: closing, summary: closing, voices: voices.length }, evidence: { members: MEMBER_COUNT, answered: voices.length } };
};
/** The step with the model of the request that runs it. */
export const guestToastHandlers = (call: (prompt: string) => Promise<string>, prepared?: () => string): Record<string, InProcessHandler> => ({ 'guest-toast-write': guestToastWrite(call, prepared) });

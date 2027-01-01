// TERMINAL-HAND — one door for every line the app itself writes into a terminal tile (the «Conductor» bar, the chat's `cells_send`).
// S: the bar wrote text and Enter in one piece. C: Codex takes that as a paste: the line stayed in its box and the chat said «sent»; it
// was also glued to the person's half line, and with «Update now?» on the screen its Enter would have installed software (seen 12-31).
// Q: when may a machine press keys, and when may it say «sent»? A: only into a program we know, with an empty box, no question, no
// running turn and quiet keys; text and Enter apart; «sent» only after the box let the line go.
// Observe = `terminal.hand` log rows · judge = the reason in the answer · recover = nothing was written, the person can press again.
import { debug } from '../debug/log.js';
import { paneStatus } from '../agent-terminal/pane-status.js';
import type { PreviewTerminal } from '../preview/terminal.js';
import policy from '../../graphs/policies/terminal-hand.yaml';
import { boxHolds, boxOf, type Box } from './box.js';
import * as terminalFront from './front.js';
import type { FrontProgram } from './front.js';
import { personKeys } from './person-keys.js';

export const HAND_POLICY = policy as { readonly quiet_ms: number; readonly enter_after_ms: number; readonly enter_after_windows_ms: number;
  readonly drawn_ms: number; readonly look_ms: number; readonly look_every_ms: number; readonly max_chars: number; readonly shell_start_ms: number };

/** Why nothing was written. */
export type HeldWhy = 'typing' | 'unsent-text' | 'question' | 'working' | 'other-program' | 'not-known' | 'closed' | 'empty' | 'too-long';
/** `sent` = the terminal took it · `held` = nothing was written · `unsure` = written, but nobody can say that it was taken: never written twice. */
export type HandAnswer = { readonly state: 'sent' } | { readonly state: 'held'; readonly why: HeldWhy } | { readonly state: 'unsure' };

/** The same for a model that reads English. */
export const HELD_SAYS: Record<HeldWhy, string> = {
  'typing': 'the person is typing there right now',
  'unsent-text': 'its line may hold text that is not sent yet',
  'question': 'it asks the person something; only the person answers that, in the terminal',
  'working': 'its turn is still running; send it when the turn has ended',
  'other-program': 'another program holds the terminal',
  'not-known': 'it cannot be told what the terminal waits for',
  'closed': 'the terminal is closed',
  'empty': 'the line is empty',
  'too-long': 'the line is too long; put it into a file and send its path',
};

type Tile = Pick<PreviewTerminal, 'isAlive' | 'shellPid' | 'cellsNow' | 'write'>;
interface Look { readonly front: FrontProgram; readonly held?: HeldWhy; readonly working: boolean; readonly box: Box }

async function look(pt: Tile, hint: string | undefined): Promise<Look> {
  const none: Box = { state: 'unknown', text: '' };
  if (!pt.isAlive) return { front: 'unknown', held: 'closed', working: false, box: none };
  const front = await terminalFront.frontProgram(pt.shellPid, hint);
  if (front === 'other') return { front, held: 'other-program', working: false, box: none };
  if (front === 'unknown') return { front, held: 'not-known', working: false, box: none };
  // A shell at its prompt takes a line; what stands on that line is known from the keys only. A shell that asks for a password or anything
  // else looks the same from its processes, so its terminal is asked too.
  if (front === 'shell') {
    const waits = await terminalFront.shellWaits(pt.shellPid);
    const why: HeldWhy | undefined = waits !== 'line' ? waits : personKeys(pt).unsent ? 'unsent-text' : undefined;
    return { front, working: false, box: none, ...(why ? { held: why } : {}) };
  }
  const cells = await pt.cellsNow();
  const status = paneStatus({ pane: '', alive: true, exited: false, screen: cells.rows.map((row) => row.text).join('\n'), lastOutputAt: undefined, now: 0, kind: front });
  const box = boxOf(cells, front);
  const working = status.state === 'working';
  const held: HeldWhy | undefined = status.waitsFor === 'approval' ? 'question' : working ? 'working'
    : box.state === 'text' ? 'unsent-text' : box.state === 'unknown' ? 'not-known' : undefined;
  return { front, working, box, ...(held ? { held } : {}) };
}

/** A shell that was just opened reads its start files first, and one of them may ask something. Null = it stands at its prompt; else why not. */
export async function shellPrompt(pt: Tile, forMs: number, aborted: () => boolean = () => false): Promise<HeldWhy | null> {
  for (const until = Date.now() + forMs; ; await pause(HAND_POLICY.look_every_ms)) {
    const now = await look(pt, undefined), why = now.held ?? (now.front === 'shell' ? null : 'not-known');
    if (why === null || why === 'closed' || aborted() || Date.now() >= until) return why;
  }
}

/** Two writers never meet in one box. */
const turns = new WeakMap<object, Promise<unknown>>();
const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); }); // wait-reason: the program needs this long to take what was written

export function writeLine(pt: Tile, line: string, opts: { readonly hint?: string; readonly aborted?: () => boolean } = {}): Promise<HandAnswer> {
  const mine = (turns.get(pt) ?? Promise.resolve()).then(() => write(pt, line, opts));
  turns.set(pt, mine.catch(() => { /* the next writer looks for itself */ }));
  return mine;
}

async function write(pt: Tile, raw: string, opts: { readonly hint?: string; readonly aborted?: () => boolean }): Promise<HandAnswer> {
  const done = (answer: HandAnswer, front: FrontProgram): HandAnswer => {
    debug.log('terminal.hand', answer.state, { front, ...(answer.state === 'held' ? { why: answer.why } : {}) });
    return answer;
  };
  const held = (why: HeldWhy, front: FrontProgram = 'unknown'): HandAnswer => done({ state: 'held', why }, front);
  // A control letter inside a line would press a key: it becomes a blank.
  const line = raw.replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim();
  if (line === '') return held('empty');
  if (line.length > HAND_POLICY.max_chars) return held('too-long');
  if (Date.now() - personKeys(pt).at < HAND_POLICY.quiet_ms) return held('typing');
  let before = await look(pt, opts.hint);
  // It is between two commands or still starting: a moment later it stands at its prompt.
  if (before.front === 'shell' && before.held === 'not-known') { await shellPrompt(pt, HAND_POLICY.look_ms, opts.aborted); before = await look(pt, opts.hint); }
  if (before.held) return held(before.held, before.front);
  if (opts.aborted?.()) return held('closed', before.front);
  const started = Date.now();
  if (!pt.write(line)) return held('closed', before.front);
  await pause(process.platform === 'win32' ? HAND_POLICY.enter_after_windows_ms : HAND_POLICY.enter_after_ms);
  const agent = before.front !== 'shell';
  // Between text and Enter everything may have changed: a key of the person, a question, another program. Then no Enter. A busy machine
  // draws the line late (seen on a loaded server: the order stayed in the box for ever), so an open look is asked again.
  const ready = async (): Promise<boolean> => {
    for (const until = Date.now() + HAND_POLICY.drawn_ms; ; await pause(HAND_POLICY.look_every_ms)) {
      if (personKeys(pt).at >= started || !pt.isAlive || opts.aborted?.()) return false;
      const now = await look(pt, opts.hint);
      if (now.front === before.front && (agent ? (boxHolds(now.box, line) && now.held === 'unsent-text') : now.held !== 'question' && now.held !== 'not-known')) return personKeys(pt).at < started && !opts.aborted?.(); // a stop during this look counts too
      const late = now.front === 'unknown' || (now.front === before.front && now.held !== 'question');
      if (!late || Date.now() >= until) return false;
    }
  };
  if (!await ready()) return done({ state: 'unsure' }, before.front);
  pt.write('\r');
  if (!agent) return done({ state: 'sent' }, before.front);
  for (let press = 1; ; press += 1) {
    const until = Date.now() + HAND_POLICY.look_ms;
    let gone = 0;
    while (Date.now() < until) {
      await pause(HAND_POLICY.look_every_ms);
      const now = await look(pt, opts.hint);
      // A busy machine can leave one question open; the next look asks again.
      if (now.front === 'unknown' && pt.isAlive) continue;
      // The program ended, or the person pressed a key meanwhile: what became of the line is not known.
      if (now.front !== before.front || personKeys(pt).at >= started) return done({ state: 'unsure' }, before.front);
      if (now.working || now.box.state === 'empty') return done({ state: 'sent' }, before.front);
      // «/model» opens a list where the box was: the line has left it. Seen twice, so a half-drawn screen does not count.
      gone = boxHolds(now.box, line) ? 0 : gone + 1;
      if (gone > 1) return done({ state: 'sent' }, before.front);
    }
    // One more Enter at most, and only on our own line alone in the box.
    if (press > 1 || !await ready()) return done({ state: 'unsure' }, before.front);
    pt.write('\r');
  }
}

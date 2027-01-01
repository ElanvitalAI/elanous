// TERMINAL-TEAM — one member = one real terminal. It gets an order, and what comes back is the program's own report of that order.
// Rules: a line goes in only through the guarded door (../terminal-hand) · an order is typed once, never again when it is not certain ·
// only the last line with the order's own number is a result · a program that ended without it has failed · silence is «not known».
import { frontProgram } from '../terminal-hand/front.js';
import { HELD_SAYS, writeLine, type HandAnswer } from '../terminal-hand/write-line.js';
import type { PreviewTerminal } from '../preview/terminal.js';
import { paneStatus } from '../agent-terminal/pane-status.js';
import type { HelperStart } from './helper.js';
import { orderText, readEnding, type TeamFolder } from './letters.js';
import { PersonUse } from './person-holds.js';
import { TEAM_POLICY } from './policy.js';
import { CANNOT_SIGN_IN } from '../kit/team-run/view.js';
import { signInNotice, signInScreen } from './sign-in.js';
import { orderLine, startLine, takesFirstOrder, type TeamAgent } from './start-line.js';

export type MemberState = 'idle' | 'working' | 'asks' | 'waits' | 'done' | 'failed' | 'stopped' | 'unknown';
export interface MemberPlan { readonly name: string; readonly agent: TeamAgent | 'helper'; readonly does: string; readonly writes: boolean;
  /** Words for this member only; what it does is read by all of them. */
  readonly privately?: string;
  /** The member it works for; without it: the lead. */
  readonly under?: string }
export type TerminalPlan = MemberPlan & { readonly agent: TeamAgent };
export type Tile = Pick<PreviewTerminal, 'isAlive' | 'shellPid' | 'cellsNow' | 'write'>;
export interface OpenTile { readonly terminalId: string; readonly tile: Tile }
export interface OrderResult { readonly ok: boolean; readonly output: string; readonly why?: string; readonly to?: string; readonly left?: string }
export interface MemberPorts { open(line: string, member: TerminalPlan): Promise<OpenTile>; front?: typeof frontProgram; readonly helper?: HelperStart;
  /** Keeps what stands in the terminal, for the time after a restart. */
  keep?(terminalId: string, rows: readonly string[]): void }

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); }); // wait-reason: the program's next report, or its box becoming free

export class Member {
  state: MemberState = 'idle';
  /** What it waits for or asks, in plain words. */
  why = '';
  since = Date.now();
  opened: OpenTile | undefined;
  readonly use = new PersonUse();
  /** Its terminal is being opened now. */
  opening = false;
  private kept = '';
  private keptAt = 0;
  private open: Promise<unknown> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly plan: TerminalPlan, private readonly folder: TeamFolder, private readonly ports: MemberPorts, private readonly changed: () => void, private readonly others: readonly string[] = []) {}

  private set(state: MemberState, why = ''): void {
    if (this.state === state && this.why === why) return;
    if (this.state !== state) this.since = Date.now();
    this.state = state; this.why = why;
    this.changed();
  }

  /** Ends when no terminal of this member is being opened any more. */
  settled(): Promise<unknown> { return this.open; }

  private keep(rows: readonly string[]): void {
    const text = rows.join('\n');
    if (text === this.kept || Date.now() - this.keptAt < KEEP_MS) return;
    this.kept = text; this.keptAt = Date.now();
    this.ports.keep?.(this.opened!.terminalId, rows);
  }

  /** One order after the other: a letter never goes into a running turn. */
  order(id: string, task: string, signal: AbortSignal | undefined, writes = this.plan.writes): Promise<OrderResult> {
    const mine = this.queue.then(() => this.run(id, task, signal, writes));
    this.queue = mine.catch(() => { /* the next order looks for itself */ });
    return mine;
  }

  private async run(id: string, task: string, signal: AbortSignal | undefined, writes: boolean): Promise<OrderResult> {
    const end = (state: MemberState, result: OrderResult): OrderResult => { this.set(state, result.why ?? ''); return result; };
    if (signal?.aborted) return end('stopped', { ok: false, output: '', why: 'stopped' });
    // An order that was waiting behind the one that could not begin: nothing is typed.
    if (this.why === CANNOT_SIGN_IN) return { ok: false, output: '', why: CANNOT_SIGN_IN };
    const file = this.folder.writeOrder(id, orderText(id, { team: this.folder.team, member: this.plan.name, task, writes, others: this.others }));
    this.folder.read(this.plan.name); // reports of earlier turns do not belong to this order
    const line = orderLine(file), until = Date.now() + TEAM_POLICY.member_minutes * 60_000;
    let typed = false, last = '', began = Date.now(), running = false, reminded = false, over = 0, moved = false, reported = false, busyAt = Date.now();
    if (!this.opened) {
      this.set('working');
      this.opening = true;
      const opening = this.ports.open(startLine(this.plan.agent, this.plan.name, this.folder, line), this.plan).then((tile) => { this.opened = tile; }).finally(() => { this.opening = false; });
      this.open = opening.catch(() => { /* told below */ });
      try { await opening; } catch (error) {
        return end('failed', { ok: false, output: '', why: `its terminal did not open: ${error instanceof Error ? error.message : String(error)}` });
      }
      typed = takesFirstOrder(this.plan.agent);
      began = Date.now();
      this.changed(); // the record names its terminal from now on
    }
    const front = this.ports.front ?? frontProgram;
    const signedOut = (): OrderResult => end('failed', { ok: false, output: '', why: CANNOT_SIGN_IN });
    const rowsNow = async (): Promise<string[]> => (await this.opened!.tile.cellsNow()).rows.map((row) => row.text);
    for (let turn = 0; Date.now() < until; turn += 1) {
      if (signal?.aborted) return end('stopped', { ok: false, output: last, why: 'stopped' });
      const { tile } = this.opened!;
      let asked = '';
      for (const report of this.folder.read(this.plan.name)) {
        reported = true;
        running = true; // whoever reports has started, also when it was gone again before anybody looked
        if (report.kind === 'took') { moved = true; this.set('working'); }
        if (report.kind === 'asks') asked = report.what;
        if (report.kind === 'failed' && tile.isAlive && signInScreen(this.plan.agent, await rowsNow())) return signedOut();
        if (report.kind === 'failed') return end('failed', { ok: false, output: last, why: 'the program could not finish its turn (limit, login or connection)' });
        if (report.kind === 'left') return end('failed', { ok: false, output: last, why: 'the program was ended before it was done' });
        if (report.kind !== 'ended') continue;
        const done = readEnding(report.text, id);
        if (done) return end(done.ending === 'ok' ? 'done' : 'failed', { ok: done.ending === 'ok', output: done.body, ...(done.to ? { to: done.to, left: done.left! } : {}), ...(done.ending === 'ok' ? {} : { why: 'the member says that it could not do it' }) });
        // Codex reports hidden turns of its own; only words that answer this order are kept.
        if (report.given && !report.given.includes(file) && !report.given.includes(id)) continue;
        if (signInNotice(this.plan.agent, report.text)) return signedOut();
        last = report.text; over = Date.now();
      }
      if (!tile.isAlive) return end('failed', { ok: false, output: last, why: 'the terminal was closed' });
      const program = await front(tile.shellPid, this.plan.agent);
      if (program === this.plan.agent) running = true;
      else if (program === 'shell' && (running || Date.now() - began > START_MS)) return end('failed', { ok: false, output: last, why: running ? 'the program ended before it was done' : `«${this.plan.agent}» did not start` });
      if (typed) {
        const cells = await tile.cellsNow();
        this.keep(cells.rows.map((row) => row.text));
        const status = paneStatus({ pane: '', alive: true, exited: false, screen: cells.rows.map((row) => row.text).join('\n'), lastOutputAt: undefined, now: 0, kind: this.plan.agent });
        this.use.look(tile, !!asked || status.waitsFor === 'approval');
        if (asked || status.waitsFor === 'approval') this.set('asks', asked || questionOn(cells.rows.map((row) => row.text)) || status.reason.replace(/^screen: /u, ''));
        // Not over yet: Codex reports a title for the talk before it works, and a hook runs before the screen is quiet. The report is kept;
        // forgetting it left a member «working» for ever when its answer had no last line (seen on a slow server).
        else if (status.state === 'working') { moved = true; busyAt = Date.now(); if (over) over = Date.now(); this.set('working'); }
        // Its turn ended without the last line: it is reminded once. After that the person sees what it said, and may answer it.
        else if (over && Date.now() - over < STILL_MS) this.set('working');
        else if (over && !reminded) {
          const answer = await writeLine(tile, `If order ${id} is done, end with the last line it asks for. If you need something from the person, ask now.`, { hint: this.plan.agent });
          if (answer.state === 'held') this.set(answer.why === 'question' ? 'asks' : 'waits', HELD_SAYS[answer.why]);
          else reminded = true;
          if (answer.state === 'sent') over = 0;
        } else if (over) this.set('asks', last.trim().split('\n').at(-1) ?? '');
        // It worked and rests, but its report never came (an older eln knows none): the person has to look, «working» would be wrong.
        else if ((!moved || !reported) && Date.now() - (moved ? busyAt : began) > START_MS && signInScreen(this.plan.agent, cells.rows.map((row) => row.text))) return signedOut();
        else if (moved && !reported && Date.now() - busyAt > START_MS) this.set('unknown', 'it rests, but it has reported nothing; look at the terminal');
        // A sign-in or «trust this folder?» screen we do not know: the person has to look.
        else if (!moved && Date.now() - began > START_MS) this.set('unknown', 'it has not begun; look at the terminal');
      } else if (program !== this.plan.agent) {
        // It is still starting. The line is for this program; in a bare shell it would be a command.
        this.set('working');
      } else {
        const answer: HandAnswer = await writeLine(tile, line, { hint: this.plan.agent, aborted: () => signal?.aborted === true });
        if (answer.state === 'held') {
          if (answer.why === 'closed') return end('failed', { ok: false, output: '', why: 'the terminal was closed' });
          this.set(answer.why === 'question' ? 'asks' : 'waits', HELD_SAYS[answer.why]);
          await pause(TEAM_POLICY.retry_line_ms);
          continue;
        }
        typed = true;
        began = busyAt = Date.now();
        this.set(answer.state === 'sent' ? 'working' : 'unknown', answer.state === 'sent' ? '' : 'the order was written, but it is not certain that it was sent');
      }
      await pause(TEAM_POLICY.look_every_ms);
    }
    return end('unknown', { ok: false, output: last, why: `nothing was reported for ${TEAM_POLICY.member_minutes} minutes; the terminal is left as it is` });
  }
}
/** Codex and Claude Code ask it in several words, with more text behind it in the same row; the line of the chat has one sentence for all. */
const FOLDER_QUESTION = /\btrust this folder\?|\bdo you trust the (?:contents|files)\b|\bis this a project you (?:created or one you )?trust\b/iu;
/** What a question on the screen asks: the last lines that end with a question mark, joined when the terminal broke them. Pure. */
export function questionOn(rows: readonly string[]): string {
  const lines = rows.map((row) => row.replace(/^[\s│┃|>❯›]+|[\s│┃|]+$/gu, ''));
  if (FOLDER_QUESTION.test(lines.filter(Boolean).slice(-12).join(' '))) return 'May it work in this folder?'; // not-policy: the question with its text and choices
  const end = lines.length - 1 - [...lines].reverse().findIndex((line) => /[?？]$/u.test(line));
  if (end >= lines.length) return '';
  let from = end;
  while (from > 0 && end - from < 3 && /[^.?!:。？！]$/u.test(lines[from - 1]!) && !/^\d+\. /u.test(lines[from]!)) from -= 1; // not-policy: a question is short; more rows are another paragraph
  return lines.slice(from, end + 1).join(' ').replace(/^Reason: /u, '');
}
/** A shell reads its start files and the program starts; after this a bare shell means that nothing started. */
const START_MS = 20_000; // not-policy: a busy computer needs ten seconds
/** The text of a terminal is kept at most this often. */
const KEEP_MS = 5_000; // not-policy: a restart may lose the last seconds of a screen, not more
/** A turn is over when its report has come and nothing has moved for this long. */
const STILL_MS = 6_000; // not-policy: Codex reports the title of a new talk some seconds before its first work shows

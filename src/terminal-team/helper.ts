// TERMINAL-TEAM — a member without a terminal: it takes one part, reads, and answers into the same letters as everybody else.
// It is started by the door we have (a subagent of this chat); it cannot write, type into a terminal or ask the person.
import type { TeamFolder } from './letters.js';
import type { MemberPlan, MemberState, OrderResult } from './member.js';
import { TEAM_POLICY } from './policy.js';

export interface HelperTask { readonly name: string; readonly prompt: string }
export type HelperStart = (task: HelperTask, signal: AbortSignal, seen: { started(): void; said(words: string): void }) => Promise<OrderResult>;

export class Helper {
  state: MemberState = 'idle';
  why = '';
  since = Date.now();
  readonly opened = undefined;
  /** Its last words while it works, its answer afterwards. */
  words = '';
  /** The program behind it has not ended yet, whatever was asked of it. */
  running = false;
  private readonly own = new AbortController();

  constructor(readonly plan: MemberPlan, private readonly folder: TeamFolder, private readonly start: HelperStart, private readonly changed: () => void) {}

  private set(state: MemberState, why = ''): void {
    if (this.state !== state) this.since = Date.now();
    this.state = state; this.why = why;
    this.changed();
  }

  get stopped(): boolean { return this.own.signal.aborted; }

  /** Ends this one only. What it had said is kept. */
  stop(why = 'stopped'): void {
    if (this.stopped) return;
    this.own.abort(why);
    if (this.state !== 'done' && this.state !== 'failed') this.set('stopped', why);
  }

  async order(id: string, task: string, signal: AbortSignal | undefined): Promise<OrderResult> {
    const kept = (): string => this.words.trim();
    if (this.stopped || signal?.aborted) return { ok: false, output: kept(), why: String(this.own.signal.reason ?? 'stopped') };
    this.folder.writeOrder(id, task);
    const late = AbortSignal.timeout(TEAM_POLICY.member_minutes * 60_000), cut = AbortSignal.any([this.own.signal, late, ...(signal ? [signal] : [])]);
    this.words = '';
    this.running = true;
    this.set('waits', 'waits for its turn');
    const work = this.start({ name: this.plan.name, prompt: task }, cut, {
      started: () => { if (!cut.aborted) this.set('working'); },
      said: (words) => { this.words = (this.words + words).slice(-KEPT_CHARS); },
    }).catch((error: unknown): OrderResult => ({ ok: false, output: '', why: error instanceof Error ? error.message : String(error) })).finally(() => { this.running = false; });
    // It is not waited for once it was called off; whether it really ended is said by `running`.
    const cutOff = new Promise<null>((resolve) => { if (cut.aborted) resolve(null); else cut.addEventListener('abort', () => resolve(null), { once: true }); });
    const done = await Promise.race([work, cutOff]);
    if (!done || cut.aborted) {
      const why = this.stopped ? String(this.own.signal.reason) : late.aborted ? `it did not end in ${TEAM_POLICY.member_minutes} minutes` : 'stopped';
      this.set('stopped', why);
      if (kept()) this.folder.writeOrder(`${id}-kept`, kept());
      return { ok: false, output: kept(), why };
    }
    const ok = done.ok && done.output.trim() !== '';
    if (done.output.trim()) { this.words = done.output; this.folder.writeOrder(`${id}-answer`, done.output); }
    this.set(ok ? 'done' : 'failed', ok ? '' : done.why ?? 'it gave no answer');
    return { ok, output: done.output, ...(ok ? {} : { why: this.why }) };
  }
}
const KEPT_CHARS = 20_000; // not-policy: the end of what it said is enough to go on from

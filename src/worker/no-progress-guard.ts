// NO-PROGRESS-GUARD (12-22 «no limit on tool use»). S: a subagent's tool calls were counted, and the count ended work that was going well.
// C: without a count a loop that repeats itself would run until its time is up. Q: what tells the two apart? A: what comes back. A call whose
// (tool, arguments, result) was seen before brings nothing new. Enough of those in a row, for long enough, is a loop. The model is told so
// and may still write its answer or try something else; if it goes on asking the same, its body ends.
// Waiting is not a loop. A body that started work in the background, or whose repeated call takes a while, reads the same state many times
// while a test run is silent; the longer wait applies to it. It ends once such a look has changed and the body went on to something new.
// The state outside can change after the first refusal, so every `lookEvery`th repeated call is really run: a new result clears everything.
// 세 얼굴: 관측 = `worker.no-progress` / 판단 = worker-capability.yaml no_progress / 수복 = a new result clears it.
import { createHash } from 'node:crypto';
import { debug } from '../debug/log.js';
import { loadWorkerCapabilityPolicy, type NoProgressRule } from './capability-policy.js';

export const NO_PROGRESS = 'no new result';
const digest = (value: unknown): string => {
  let text: string | undefined;
  try { text = JSON.stringify(value); } catch { /* a value JSON cannot hold */ }
  return createHash('sha1').update(text ?? String(value)).digest('hex');
};

/** Does this call leave work running behind it? */
function startsWork(tool: string, args: unknown): boolean {
  const a = (args ?? {}) as { run_in_background?: unknown; command?: unknown };
  const command = typeof args === 'string' ? args : typeof a.command === 'string' ? a.command : '';
  return a.run_in_background === true || tool === 'PtyShellStart' || /\b(nohup|setsid)\b|[^&>]&\s*($|[\n;)])/.test(command);
}

export class NoProgressGuard {
  private readonly asked = new Set<string>();
  private readonly seen = new Set<string>();
  private repeats = 0;
  private refused = 0;
  private waits = false;
  private background = false;
  /** What was asked since work was started in the background; `moved` = one of those looks has changed. */
  private looks = new Set<string>();
  private moved = false;
  private sinceLook = 0;
  private newAt: number;
  /** Set once the body should end. */
  stopped: string | null = null;
  constructor(private readonly body: string, private readonly rule: NoProgressRule = loadWorkerCapabilityPolicy().noProgress,
    private readonly now: () => number = Date.now) { this.newAt = now(); }

  /** Run one tool call, or answer it with why it was not run. `onStop` ends the body. */
  async run<T>(tool: string, args: unknown, call: () => T | Promise<T>, onStop: () => void = () => {}): Promise<T | string> {
    const question = digest([tool, args]), minutes = (this.now() - this.newAt) / 60_000;
    if (this.repeats >= this.rule.calls && minutes >= (this.waits || this.background ? this.rule.waitingMinutes : this.rule.minutes) && this.asked.has(question)
      && ++this.sinceLook % this.rule.lookEvery !== 0) {
      const why = `${NO_PROGRESS} in ${this.repeats} calls over ${Math.round(minutes)} min`;
      if (this.refused++ === 0) debug.log('worker.no-progress', 'refused', { body: this.body, tool, repeats: this.repeats, minutes: Math.round(minutes) }, { level: 'warn' });
      if (this.refused >= this.rule.refusals && !this.stopped) {
        this.stopped = why;
        debug.log('worker.no-progress', 'stopped', { body: this.body, tool, repeats: this.repeats, minutes: Math.round(minutes) }, { level: 'error' });
        onStop();
      }
      return `NOT RUN: ${why}. This call was made before. Do something different, or end with «BLOCKED: <reason> · <what you tried>».`;
    }
    this.asked.add(question);
    const starts = startsWork(tool, args), looked = this.looks.has(question);
    if (starts) { this.background = true; this.moved = false; this.looks.clear(); } else if (this.background) this.looks.add(question);
    const from = this.now();
    let result: T | undefined, failure: unknown, failed = false;
    try { result = await call(); } catch (error) { failure = error; failed = true; }
    const answer = digest([question, failed ? String(failure) : result]);
    if (this.seen.has(answer)) {
      this.repeats++;
      this.waits ||= this.now() - from >= this.rule.slowCallSec * 1000;
    } else {
      this.seen.add(answer);
      this.repeats = this.refused = this.sinceLook = 0; this.waits = false; this.newAt = this.now();
      if (looked) this.moved = true;
      else if (this.moved && !starts) { this.background = this.moved = false; this.looks.clear(); }
    }
    if (failed) throw failure;
    return result as T;
  }
}

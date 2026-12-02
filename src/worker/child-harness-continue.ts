// CHILD-HARNESS-CONTINUE — one `eln agent --json` turn ends on a tool-call cap or an interim
// report, so a mid-size cell never finishes. When the reply has not met done-when, the driver
// continues the SAME session (goal-continue) up to the policy cap. The end state is explicit:
// done · blocked · budget. The cap is a policy number, never a code constant.
//
// This module is the continue loop only. The fleet driver that owns the worktree
// (src/worker/fleet-child-harness.ts, PR #42100) calls `continueChildHarness` after the first
// process exits. Until that driver lands, the loop is the done-when of this cell.

export const CHILD_HARNESS_END_STATES = ['done', 'blocked', 'budget'] as const;
export type ChildHarnessEndState = (typeof CHILD_HARNESS_END_STATES)[number];

/** Policy slice the continue loop reads. `continueCap` is how many extra same-session turns. */
export interface ChildHarnessContinuePolicy {
  /** Extra turns after the first. 0 = one shot (today's behaviour). */
  readonly continueCap: number;
  /** Argv template. `{goal}` and `{session}` are replaced. `{session}` is empty on the first turn. */
  readonly argv: readonly string[];
}

export interface ChildHarnessTurn {
  readonly reply: string;
  /** `eln agent --json` session id. Later turns pass it back as `--session`. */
  readonly sessionId: string | null;
  readonly exitCode: number | null;
}

export interface ChildHarnessContinueResult {
  readonly state: ChildHarnessEndState;
  readonly turns: number;
  readonly sessionId: string | null;
  readonly reply: string;
  readonly reason: string;
}

/** A reply that stopped early: tool-cap exhaustion or an interim report that is not the end. */
export function childHarnessReplyIsInterim(reply: string): boolean {
  const text = reply.trim();
  if (!text) return true;
  if (/도구 호출 상한|tool[- ]call cap|turn budget|budget exhausted/i.test(text)) return true;
  if (/중간 보고|이어서|다음 턴|still working|not done yet/i.test(text)) return true;
  return false;
}

/**
 * Explicit end line the child is asked to print.
 * `CHILD_HARNESS_END done|blocked|budget <one line>`.
 * Absent → the turn is interim (continue) unless the cap is spent.
 */
export function childHarnessEndState(reply: string): ChildHarnessEndState | null {
  const match = reply.match(/CHILD_HARNESS_END\s+(done|blocked|budget)\b/);
  return match ? (match[1] as ChildHarnessEndState) : null;
}

/** Last JSON line `{reply, sessionId}` from `eln agent --json`, else the raw tail. */
export function parseChildHarnessTurn(out: string, exitCode: number | null): ChildHarnessTurn {
  for (const line of out.trim().split('\n').reverse()) {
    try {
      const parsed = JSON.parse(line) as { reply?: unknown; sessionId?: unknown };
      if (typeof parsed.reply === 'string') {
        return {
          reply: parsed.reply,
          sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId ? parsed.sessionId : null,
          exitCode,
        };
      }
    } catch { /* not JSON */ }
  }
  const reply = out.trim().split('\n').filter((line) => line.trim()).at(-1) ?? '';
  return { reply, sessionId: null, exitCode };
}

/** Build the next argv. The first turn has no session; later turns pin `--session <id>`. */
export function childHarnessArgv(
  template: readonly string[],
  goal: string,
  sessionId: string | null,
): string[] {
  const argv = template.map((part) => part.split('{goal}').join(goal).split('{session}').join(sessionId ?? ''));
  if (sessionId && !argv.includes('--session')) {
    const agentAt = argv.indexOf('agent');
    const at = agentAt >= 0 ? agentAt + 1 : argv.length;
    argv.splice(at, 0, '--session', sessionId);
  }
  return argv.filter((part) => part !== '');
}

const CONTINUE_LINE = [
  'done-when is not met. Continue the SAME session.',
  'When you finish, end with exactly one line: CHILD_HARNESS_END done <one line>.',
  'If you are blocked, end with: CHILD_HARNESS_END blocked <one line>.',
  'Do not end with an interim report.',
].join(' ');

/**
 * Run the first turn, then same-session continues while the reply is interim and the
 * policy cap remains. End states:
 * - done / blocked — the child printed that end line
 * - budget — the cap was spent (or a later turn could not keep the session) while still interim
 */
export async function continueChildHarness(opts: {
  readonly goal: string;
  readonly policy: ChildHarnessContinuePolicy;
  readonly run: (argv: readonly string[]) => Promise<{ readonly out: string; readonly exitCode: number | null }>;
}): Promise<ChildHarnessContinueResult> {
  const cap = opts.policy.continueCap;
  let sessionId: string | null = null;
  let reply = '';
  let turns = 0;
  const limit = 1 + (Number.isInteger(cap) && cap > 0 ? cap : 0);
  for (let i = 0; i < limit; i++) {
    const goal = i === 0 ? opts.goal : `${opts.goal}\n\n${CONTINUE_LINE}`;
    const argv = childHarnessArgv(opts.policy.argv, goal, sessionId);
    const ran = await opts.run(argv);
    const turn = parseChildHarnessTurn(ran.out, ran.exitCode);
    turns += 1;
    reply = turn.reply;
    if (turn.sessionId) sessionId = turn.sessionId;
    const end = childHarnessEndState(reply);
    if (end === 'done' || end === 'blocked') {
      return { state: end, turns, sessionId, reply, reason: end };
    }
    if (end === 'budget') {
      return { state: 'budget', turns, sessionId, reply, reason: 'child reported budget' };
    }
    const interim = childHarnessReplyIsInterim(reply) || ran.exitCode !== 0;
    if (!interim) {
      return { state: 'done', turns, sessionId, reply, reason: 'reply is not interim' };
    }
    if (i > 0 && !sessionId) {
      return { state: 'budget', turns, sessionId, reply, reason: 'no session to continue' };
    }
  }
  return { state: 'budget', turns, sessionId, reply, reason: `continue cap ${cap} spent` };
}

// CHILD-HARNESS-CONTINUE — one `eln agent --json` turn ends on a tool-call cap or an interim
// report, so a mid-size cell never finishes. When the reply has not met done-when, the driver
// continues the SAME session (goal-continue) up to the policy cap. The end state is explicit:
// done · blocked · budget. The cap is a policy number, never a code constant.
//
// The fleet driver that owns the worktree (src/worker/fleet-child-harness.ts) runs every turn through
// `continueChildHarness`; the cap comes from graphs/policies/worker-fleet.yaml drivers.child-harness.continue,
// sized down by the spawn's budget (`childHarnessContinueCap`). Anything but `done` is reported as incomplete.
import { GAVE_UP } from './open-rows.js';
import { existsSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { askBudget, type BlockedVerdict } from './blocked-claim.js';

export const CHILD_HARNESS_END_STATES = ['done', 'blocked', 'budget'] as const;
export type ChildHarnessEndState = (typeof CHILD_HARNESS_END_STATES)[number];

/** Policy slice the continue loop reads. `continueCap` is how many extra same-session turns. */
export interface ChildHarnessContinuePolicy {
  /** Extra turns after the first. 0 = one shot (today's behaviour). */
  readonly continueCap: number;
  /** All extra turns while the folder keeps changing. Absent = continueCap. */
  readonly mostCap?: number;
  /** Argv template. `{goal}` and `{session}` are replaced. `{session}` is empty on the first turn. */
  readonly argv: readonly string[];
}

export interface ChildHarnessTurn {
  readonly reply: string;
  /** `eln agent --json` session id. Later turns pass it back as `--session`. */
  readonly sessionId: string | null;
  readonly exitCode: number | null;
  /** The brain the turn says really answered. `eln agent --json` also prints the asked `provider` and `model`; those are no proof. */
  readonly answeredBy?: import('../agent/types.js').AnsweredBrain;
}

export interface ChildHarnessContinueResult {
  /** The brains that answered, when the body can name them. The last one gave the last answer. */
  readonly brains?: readonly import('../agent/types.js').AnsweredBrain[];
  readonly resumeCount?: number;
  /** Upper bound including restart delay. */
  readonly lostMinutes?: number;
  /** A repair's focused tests were incomplete; the PR check decides. */
  readonly repairTestsNotFinished?: true;
  /** Everything else passed; the type check was ended at our own limit. */
  readonly typesNotChecked?: true;
  readonly graphRunId?: string;
  readonly stageTimings?: readonly import('./child-harness-graph.js').CapsuleStageTiming[];
  readonly member?: import('./union-member.js').UnionMember;
  readonly memberReceipt?: import('./child-harness-graph.js').UnionMemberReceipt;
  readonly state: ChildHarnessEndState;
  readonly turns: number;
  readonly sessionId: string | null;
  readonly reply: string;
  readonly reason: string;
}

// Match an exhausted per-turn tool allowance, not general blockers or ordinary mentions of tools.
const TOOL_CAP = /도구\s*(?:사용\s*)?(?:호출\s*)?(?:예산|한도|상한|크레딧)[^\n]{0,40}(?:소진|고갈|초과|끊김|중단|닿|도달|걸렸|걸려)|도구\s*호출\s*(?:한도|상한)(?:로|\s*때문)|(?:ran|run|running) out of tool calls?|tool calls? (?:ran|run) out|도구\s*호출\s*(?:상한|중단)|tool[- ]call cap|(?:reached|exceeded|exhausted)[^\n]{0,40}tool(?:[- ]call)?\s+(?:limit|budget|cap)|(?:tool|credit)[^\n]{0,40}(?:limit|budget|cap|credit)[^\n]{0,40}(?:exhaust|exceed|reached|deplet)|(?:tool|credit)[^\n]{0,40}(?:exhausted|depleted)/i;

/** A reply that stopped early: tool-cap exhaustion or an interim report that is not the end. */
export function childHarnessReplyIsInterim(reply: string): boolean {
  const text = reply.trim();
  if (!text) return true;
  const resultLine = [...text.matchAll(/^CHILD_RESULT \S+ pr=none\b.*$/gm)].at(-1)?.[0] ?? '';
  if (childResultWithoutPr(text) && /\b(?:needs-decompose|already true)\b/i.test(resultLine)) return false;
  if (TOOL_CAP.test(text) || /도구 호출 상한|turn budget|budget exhausted/i.test(text)) return true;
  if (/중간 보고|이어서|다음 턴|still working|not done yet/i.test(text)) return true;
  return false;
}

/**
 * Explicit end line the child is asked to print.
 * `CHILD_HARNESS_END done|blocked|budget <one line>`.
 * Absent → the turn is interim (continue) unless the cap is spent.
 */
export function childHarnessEndState(reply: string): ChildHarnessEndState | null {
  return childHarnessEndLine(reply)?.state ?? null;
}

/** The end line itself — it must START a line (markdown quote/code marks allowed), so a prompt echo mid-line is not an end. */
export function childHarnessEndLine(reply: string): { readonly state: ChildHarnessEndState; readonly text: string } | null {
  const match = reply.match(/^[\s>`*]*CHILD_HARNESS_END\s+(done|blocked|budget)\b[`*]*[ \t]*([^\n`]*)/m);
  return match ? { state: match[1] as ChildHarnessEndState, text: (match[2] ?? '').trim() } : null;
}

/** The body says there is nothing to ship (`CHILD_RESULT <id> pr=none …`). Running out of tool calls is a pause, not such an end, unless the result line explicitly ends (`needs-decompose` or `already true`, not `interim`). */
export function childResultWithoutPr(reply: string): boolean {
  const line = [...reply.matchAll(/^CHILD_RESULT \S+ pr=none\b.*$/gm)].at(-1)?.[0];
  return line !== undefined && !/\binterim\b/i.test(line) && (/\b(?:needs-decompose|already true)\b/i.test(line) || !TOOL_CAP.test(reply));
}

/** What every turn's child is told (the driver hands it in as the child's harness policy — the goal argv stays the goal). */
export const CHILD_HARNESS_END_INSTRUCTION = [
  'You are a child harness working one cell in your own worktree.',
  'Do not stop at an interim report: keep working until done-when is met.',
  'When the work is done, end your reply with one line that starts with CHILD_HARNESS_END done and a short summary.',
  'If you are blocked, end with one line that starts with CHILD_HARNESS_END blocked and the reason.',
].join(' ');

/** A body that owes a pull request is told the form of its last line before it starts: without all three parts it is asked again (`doneArtifactGap`). */
export const CHILD_HARNESS_PR_END_INSTRUCTION = 'The done line must name what you delivered, in this form: CHILD_HARNESS_END done PR #<number> sha <pushed commit> receipt <path or link of the check result>.';

/** Last JSON line `{reply, sessionId}` from `eln agent --json`, else the raw tail. */
export function parseChildHarnessTurn(out: string, exitCode: number | null): ChildHarnessTurn {
  for (const line of out.trim().split('\n').reverse()) {
    try {
      const parsed = JSON.parse(line) as { reply?: unknown; sessionId?: unknown; answeredBy?: { provider?: unknown; model?: unknown } };
      if (typeof parsed.reply === 'string') {
        const by = parsed.answeredBy;
        return {
          reply: parsed.reply,
          sessionId: typeof parsed.sessionId === 'string' && parsed.sessionId ? parsed.sessionId : null,
          exitCode,
          ...(typeof by?.provider === 'string' && typeof by.model === 'string' ? { answeredBy: { provider: by.provider, model: by.model } } : {}),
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
  /** A stop reason once the supervisor stopped the capsule — no further turn starts. */
  readonly stopped?: () => string | null;
  /** Observation hook after each turn (the driver emits it as an output event). */
  readonly onTurn?: (turn: number, limit: number, reply: string) => void;
  /** Outstanding push diagnostics take priority over a turn that claims completion. */
  readonly repairFeedback?: () => { message: string; retry: boolean } | null;
  /**
   * CHILD-HARNESS-DONE-NEEDS-ARTIFACT: a done line whose artifact contract is incomplete is interim.
   * Return the gap reason to continue the same session; null accepts the done. Cap spent → blocked, never done.
   */
  /** `more.open` = one more continuation of this session is still possible after this answer. */
  readonly rejectDone?: (reply: string, more?: { readonly open: boolean }) => string | null | Promise<string | null>;
  /** BLOCKED-NEEDS-EVIDENCE: a blocked line ends the body only when this takes it. Otherwise the same session goes on with what it says. */
  readonly judgeBlocked?: (reply: string, continued: number) => BlockedVerdict;
  /** What the body's folder looks like. While it changes, the cap does not run down: the cap counts turns that changed nothing. */
  readonly mark?: () => string;
}): Promise<ChildHarnessContinueResult> {
  let last: import('../agent/types.js').AnsweredBrain | undefined;
  const end = await runContinues({ ...opts, run: async argv => { const ran = await opts.run(argv); last = parseChildHarnessTurn(ran.out, ran.exitCode).answeredBy; return ran; } });
  // Only the last turn's brain: a turn that named none leaves none, whoever answered before it.
  return last ? { ...end, brains: [last] } : end;
}

async function runContinues(opts: Parameters<typeof continueChildHarness>[0]): Promise<ChildHarnessContinueResult> {
  const cap = opts.policy.continueCap;
  let sessionId: string | null = null;
  let reply = '';
  let turns = 0;
  let feedback: string | null = null;
  let lastExit: number | null = null;
  const most = Number.isInteger(cap) && cap > 0 ? cap : 0, limit = 1 + most;
  const asks = askBudget(most, opts.mark ?? (() => ''), opts.mark ? opts.policy.mostCap : undefined);
  let open = true;
  for (let i = 0; open; i++) {
    const stop = opts.stopped?.() ?? null;
    if (stop !== null) {
      return { state: 'blocked', turns, sessionId, reply, reason: `stopped: ${stop}` };
    }
    // a continuation without the session would start a fresh one — never pretend that is the same work
    if (i > 0 && !sessionId) {
      return { state: 'budget', turns, sessionId, reply, reason: 'session lost — no session id to continue' };
    }
    const goal = i === 0 ? opts.goal : `${opts.goal}\n\n${CONTINUE_LINE}${feedback ? '\n' + feedback : ''}`;
    const argv = childHarnessArgv(opts.policy.argv, goal, sessionId);
    const ran = await opts.run(argv);
    const turn = parseChildHarnessTurn(ran.out, ran.exitCode);
    turns += 1;
    reply = turn.reply;
    lastExit = ran.exitCode;
    if (turn.sessionId) sessionId = turn.sessionId;
    opts.onTurn?.(turns, limit, reply);
    const stoppedAfterRun = opts.stopped?.() ?? null;
    if (stoppedAfterRun !== null) return { state: 'blocked', turns, sessionId, reply, reason: `stopped: ${stoppedAfterRun}` };
    open = asks.take();
    const red = opts.repairFeedback?.();
    feedback = red?.message ?? null;
    if (feedback) {
      if (!sessionId || !open || !red?.retry) {
        return { state: 'blocked', turns, sessionId, reply, reason: feedback };
      }
      continue;
    }
    const end = childHarnessEndLine(reply);
    // A done line without the artifact contract is not the end — continue the same session.
    if (end?.state === 'done' || (!end && ran.exitCode === 0 && !childHarnessReplyIsInterim(reply))) {
      const gap = await opts.rejectDone?.(reply, { open: open && !!sessionId }) ?? null;
      const stoppedAfter = opts.stopped?.() ?? null;
      if (stoppedAfter !== null) return { state: 'blocked', turns, sessionId, reply, reason: `stopped: ${stoppedAfter}` };
      if (!gap) return { state: 'done', turns, sessionId, reply, reason: end?.text || 'done' };
      if (!open || gap.startsWith(GAVE_UP)) return { state: 'blocked', turns, sessionId, reply, reason: end?.text ? `${gap} (${end.text})` : gap };
      feedback = `Your last turn said done, but the delivery is not complete: ${gap}`;
      continue;
    }
    // Only override a blocked line whose own reason is a per-turn tool cap. A historical
    // mention elsewhere in the reply must not turn a genuine blocker into a retry.
    const toolCapBlocked = end?.state === 'blocked' && TOOL_CAP.test(end.text);
    if (end?.state === 'blocked' && !toolCapBlocked && opts.judgeBlocked && !opts.stopped?.()) {
      const claim = opts.judgeBlocked(reply, i);
      if (claim.accept) return { state: 'blocked', turns, sessionId, reply, reason: `blocked on ${claim.kind}: ${claim.evidence}` };
      if (open && sessionId) { feedback = `Your last turn said blocked: ${end.text || 'no reason'}. ${claim.next}`; continue; }
      return { state: 'blocked', turns, sessionId, reply, reason: `gave up with work left: ${end.text || 'no reason'}` };
    }
    if (end && end.state !== 'budget' && !toolCapBlocked) {
      return { state: end.state, turns, sessionId, reply, reason: end.text || end.state };
    }
    if (end?.state === 'budget') {
      return { state: 'budget', turns, sessionId, reply, reason: `child reported budget${end.text ? `: ${end.text}` : ''}` };
    }
    const stopAfterTurn = opts.stopped?.() ?? null;
    if (stopAfterTurn !== null) {
      return { state: 'blocked', turns, sessionId, reply, reason: `stopped: ${stopAfterTurn}` };
    }
    // done without the end line only when the process exited 0 and the reply is not an interim one
    if (ran.exitCode === 0 && !childHarnessReplyIsInterim(reply)) {
      return { state: 'done', turns, sessionId, reply, reason: 'reply is not interim' };
    }
  }
  return { state: 'budget', turns, sessionId, reply, reason: `continue cap ${cap} spent · last exit ${lastExit ?? 'signal'} · still interim` };
}

// ---------- cap from policy, sized by the parent's budget ----------

/** graphs/policies/worker-fleet.yaml drivers.child-harness.continue — every number lives there. */
export interface ChildHarnessContinueSettings {
  /** Most same-session continues in a row that change nothing in the folder. */
  readonly maxContinues: number;
  /** Most continues of one goal, while its folder keeps changing. Absent = maxContinues. */
  readonly maxTotal?: number;
  /** Wall time one turn is expected to take — a budget wall clock buys floor(wall / this) continues. */
  readonly perTurnWallMs: number;
  readonly rowsUnmoved?: number;
  readonly rowRunMs?: number;
}

const MINUTE_MS = 60_000;

export function parseChildHarnessContinueSettings(raw: unknown): { settings: ChildHarnessContinueSettings | null; errors: string[] } {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];
  const max = c.max_continues;
  const total = c.max_total;
  const perMin = c.per_turn_wall_min, rowsUnmoved = c.rows_unmoved, rowRunMin = c.row_run_min;
  if (rowsUnmoved !== undefined && (typeof rowsUnmoved !== 'number' || !Number.isInteger(rowsUnmoved) || rowsUnmoved < 1)) errors.push('drivers.child-harness.continue.rows_unmoved: an integer ≥ 1 is required');
  if (rowRunMin !== undefined && (typeof rowRunMin !== 'number' || !Number.isFinite(rowRunMin) || rowRunMin <= 0)) errors.push('drivers.child-harness.continue.row_run_min: a number > 0 is required');
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 0) errors.push('drivers.child-harness.continue.max_continues: an integer ≥ 0 is required');
  if (total !== undefined && (!Number.isInteger(total) || (total as number) < 0)) errors.push('drivers.child-harness.continue.max_total: an integer ≥ 0 is required');
  if (typeof perMin !== 'number' || !Number.isFinite(perMin) || perMin <= 0) errors.push('drivers.child-harness.continue.per_turn_wall_min: a number > 0 is required');
  return errors.length > 0
    ? { settings: null, errors }
    : { settings: { maxContinues: max as number, ...(total === undefined ? {} : { maxTotal: total as number }), perTurnWallMs: (perMin as number) * MINUTE_MS, ...(rowsUnmoved === undefined ? {} : { rowsUnmoved: rowsUnmoved as number }), ...(rowRunMin === undefined ? {} : { rowRunMs: (rowRunMin as number) * MINUTE_MS }) }, errors };
}

/** Read the continue block from the worker-fleet policy file. A missing or invalid block is an error — never a guessed cap. */
export function loadChildHarnessContinueSettings(path: string): ChildHarnessContinueSettings {
  if (!existsSync(path)) throw new Error(`worker-fleet policy missing: ${path}`);
  const doc = parseYaml(readFileSync(path, 'utf8')) as { drivers?: Record<string, { continue?: unknown } | undefined> } | null;
  const parsed = parseChildHarnessContinueSettings(doc?.drivers?.['child-harness']?.continue);
  if (!parsed.settings) throw new Error(parsed.errors.join('; '));
  return parsed.settings;
}

/** The spawn's budget (FleetSpawnInput.budget is the WorkerBudget as a JSON string). Unreadable → no budget. */
export function parseChildHarnessBudget(budget: string | undefined): { readonly wallClockMs?: number; readonly turns?: number } | null {
  if (!budget || !budget.trim()) return null;
  try {
    const v = JSON.parse(budget) as Record<string, unknown>;
    if (!v || typeof v !== 'object') return null;
    const wall = v.wallClockMs ?? v.wallMs;
    const out: { wallClockMs?: number; turns?: number } = {};
    if (typeof wall === 'number' && Number.isFinite(wall) && wall >= 0) out.wallClockMs = wall;
    if (typeof v.turns === 'number' && Number.isInteger(v.turns) && v.turns > 0) out.turns = v.turns;
    return out;
  } catch { return null; }
}

/**
 * cap = min(policy max_continues, floor(budget wall / per-turn wall), budget turns − 1).
 * No budget → the policy cap. The reason says which bound won (it lands in the incomplete reason).
 */
export function childHarnessContinueCap(
  settings: ChildHarnessContinueSettings,
  budget: { readonly wallClockMs?: number; readonly turns?: number } | null,
): { readonly cap: number; /** All asks, while the folder keeps changing. */ readonly most: number; readonly bound: string } {
  let cap = settings.maxContinues, most = Math.max(cap, settings.maxTotal ?? cap);
  let bound = `policy max_continues ${settings.maxContinues}`;
  if (budget?.wallClockMs !== undefined) {
    const byWall = Math.floor(budget.wallClockMs / settings.perTurnWallMs);
    most = Math.min(most, byWall);
    if (byWall < cap) { cap = byWall; bound = `budget wall ${budget.wallClockMs}ms / per-turn ${settings.perTurnWallMs}ms`; }
  }
  if (budget?.turns !== undefined) {
    const byTurns = budget.turns - 1;
    most = Math.min(most, byTurns);
    if (byTurns < cap) { cap = byTurns; bound = `budget turns ${budget.turns}`; }
  }
  return { cap: Math.max(0, cap), most: Math.max(0, most), bound };
}

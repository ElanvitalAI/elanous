// RUN-FAILURE-REASON (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04): a run that ended at its failure terminal kept NO run-level
// reason (the terminal branch deleted it) — the trigger registry then wrote «graph run failed: ended at failed» and RUN-DOCTOR's
// cards said «no-reason» for two days while the failing node (landing-heal collect) had recorded «set GH_REPO» all along.
// Pure: derive the run's reason from its node records — the last failing node's reason, else the node that routed to the failure
// terminal (its outcome/why), else an explicit NO_REASON marker. Never empty.
//
// LAND-TICK-FAIL-REASON-VISIBLE (12-07 20:15~21:4x): 17+ failed land ticks left only «node tick routed to failed (outcome fail)
// without a reason» — the tick recipes (`<cmd> >/dev/null && echo ok || echo fail`) threw the exit code and stderr away.
// childFailureWhy turns what a failed child left behind into ONE line (exit code ⊕ stderr's last line · secrets masked · capped);
// the recipe wrapper (scripts/graph-cmd-outcome.ts) and the ops step (kit/ops-work/step.ts) say why with it.
// 세 얼굴: 관측 = graph run 의 node why(→ failedRunReason) · 트리거 원장 launch error · 반복 경보 카드 `· why:` /
//   판단 근거 = 반복 경보 k(trigger-registry.yaml memo.k) ⊕ 길이 상한 failure_why.max_chars /
//   수복과 인계 = 주인 카드(alarmSeat) ⊕ RUN-DOCTOR 가 읽는 기존 실패 기록(launch error · fire error).
import { redactSecretText } from '../debug/secret-redaction.js';

/** The explicit marker when nothing in the run says why — the observation gap is said aloud, never silent. */
export const NO_REASON = 'no-reason';

export interface FailureNodeRecord {
  readonly nodeId: string; readonly ok: boolean; readonly exit?: number | null; readonly output?: unknown; readonly error?: string; readonly reason?: string;
  readonly failure?: { readonly message?: string };
}

const lastJson = (output: unknown): Record<string, unknown> | null => {
  if (output && typeof output === 'object' && !Array.isArray(output)) return output as Record<string, unknown>;
  if (typeof output !== 'string') return null;
  for (const line of output.trim().split('\n').reverse()) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try { const j = JSON.parse(t) as unknown; if (j && typeof j === 'object' && !Array.isArray(j)) return j as Record<string, unknown>; } catch { /* next */ }
  }
  return null;
};
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Why one node record failed (its failure message · reason · error · output why/reason/error) — '' when it says nothing. */
export function nodeFailureText(n: FailureNodeRecord): string {
  const j = lastJson(n.output);
  // GRAPH-FAIL-DETAIL-LOST: els update-all says why in `detail`. Only a failure outcome may use it: an ok step describes its success there.
  const detail = FAILURE_OUTCOMES.has(text(j?.outcome)) ? text(j?.detail).replace(/\s+/g, ' ') : undefined;
  return [n.failure?.message, n.reason, n.error, j?.why, j?.reason, j?.error, detail].map(text).find(Boolean) ?? '';
}

const repeatReason = (before: readonly FailureNodeRecord[], target: FailureNodeRecord, why: string): string => {
  const id = failureWhyIdentity(why);
  const n = before.filter(
    r => r.nodeId === target.nodeId
      && (r === target || !r.ok || FAILURE_OUTCOMES.has(text(lastJson(r.output)?.outcome)))
      && failureWhyIdentity(nodeFailureText(r)) === id,
  ).length;
  return n > 1 ? `${target.nodeId}: ${why} (${n} times in this run)` : `${target.nodeId}: ${why}`;
};

/**
 * The run-level reason of a run that ended at `terminal` (a failure terminal). `nodes` = the run's records in order (the terminal
 * gate's own record last, if any). Returns `<node>: <why>` or `NO_REASON: <node> …` — never an empty string.
 */
export function failedRunReason(nodes: readonly FailureNodeRecord[], terminal: string): string {
  const before = nodes.filter(n => n.nodeId !== terminal);
  const bad = [...nodes].reverse().find(n => !n.ok);
  if (bad) {
    const why = nodeFailureText(bad);
    const diagnostic = why ? redactSecretText(why.split(/\r?\n/u)[0]!).slice(0, 500) : '';
    const exit = typeof bad.exit === 'number' ? ` (exit ${bad.exit})` : '';
    return diagnostic ? `${repeatReason(nodes, bad, diagnostic)}${exit}` : `${NO_REASON}: node ${bad.nodeId} failed${exit} without a reason`;
  }
  // no failing record: the node before the terminal routed here by its outcome (e.g. {"outcome":"fail"} with exit 0)
  const last = before.at(-1);
  if (!last) return `${NO_REASON}: run ended at ${terminal} before any node ran`;
  const why = nodeFailureText(last);
  if (why) return repeatReason(before, last, why);
  // TRIGGER-HEALTH-1208: a cleanup node (res-burst-lease `fail` · rail `unlock-fail`) ran ok and routed to the terminal — the cause
  // is the earlier node whose outcome sent the run down the failure path (pool_start {"outcome":"fail"} with exit 0). Name it.
  const cause = before.slice(0, -1).reverse().find(n => FAILURE_OUTCOMES.has(text(lastJson(n.output)?.outcome)));
  if (cause) {
    const causeWhy = nodeFailureText(cause);
    const causeOutcome = text(lastJson(cause.output)?.outcome);
    return causeWhy ? repeatReason(before, cause, causeWhy) : `${cause.nodeId}: outcome ${causeOutcome} (no reason given) → ${last.nodeId} → ${terminal}`;
  }
  const outcome = text(lastJson(last.output)?.outcome);
  return `${NO_REASON}: node ${last.nodeId} routed to ${terminal}${outcome ? ` (outcome ${outcome})` : ''} without a reason`;
}

/** Outcomes that put a run on its failure path (a node that exits 0 but says so in its JSON). */
const FAILURE_OUTCOMES: ReadonlySet<string> = new Set(['fail', 'failed', 'error', 'refused', 'partial', 'denied', 'timeout', 'exhausted']);

const isJsonLine = (line: string): boolean => {
  if (!line.startsWith('{') && !line.startsWith('[')) return false;
  try { JSON.parse(line); return true; } catch { return false; }
};
const nonEmptyLines = (s: string | undefined): string[] => (s ?? '').split(/\r?\n/u).map(l => l.trim()).filter(Boolean);

/**
 * What a failed child said last: stderr's last non-empty line, else stdout's last non-empty line that is not JSON (a `--json`
 * summary is not a reason) — secrets masked (debug/secret-redaction) · '' when it said nothing.
 */
export function childFailureLine(o: { readonly stderr?: string; readonly stdout?: string }): string {
  const line = nonEmptyLines(o.stderr).at(-1) ?? nonEmptyLines(o.stdout).filter(l => !isJsonLine(l)).at(-1) ?? '';
  return redactSecretText(line);
}

/** `text` cut to at most `max` characters — a trailing «…» marks the cut · a surrogate pair is never split. */
export function clipWhy(text: string, max: number): string {
  if (text.length <= max) return text;
  const mark = '…';
  let cut = text.slice(0, Math.max(0, max - mark.length));
  if (/[\uD800-\uDBFF]$/u.test(cut)) cut = cut.slice(0, -1);
  return `${cut}${mark}`;
}

export interface ChildExit {
  /** The child's exit code · null when a signal ended it. */
  readonly rc: number | null;
  readonly stderr?: string;
  readonly stdout?: string;
  /** The signal that ended the child (rc null). */
  readonly signal?: string | null;
  /** The caller's deadline (or its parent's stop) ended the child. */
  readonly timedOut?: boolean;
  /** Character cap of the whole line (graphs/policies/trigger-registry.yaml failure_why.max_chars). */
  readonly max: number;
}

/**
 * One line why a child failed: `exit <rc>` (signal death `killed by <signal>` · deadline `timed out · …`), then `: <the child's
 * last line>` when it said anything — secrets masked first, then capped at `max`. Never empty.
 */
export function childFailureWhy(o: ChildExit): string {
  const head = [o.timedOut ? 'timed out' : '', o.rc !== null ? `exit ${o.rc}` : `killed by ${o.signal || 'unknown signal'}`].filter(Boolean).join(' · ');
  const line = childFailureLine(o);
  return clipWhy(line ? `${head}: ${line}` : head, o.max);
}

const failureWhyKey = (doc: unknown, key: string): number => {
  const block = doc && typeof doc === 'object' ? (doc as Record<string, unknown>).failure_why : undefined;
  const v = block && typeof block === 'object' ? (block as Record<string, unknown>)[key] : undefined;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Error(`trigger-registry policy: failure_why.${key} must be a positive integer`);
  return v;
};
/** `failure_why.max_chars` of graphs/policies/trigger-registry.yaml (the parsed document) — throws when absent or not a positive integer. */
export function parseFailureWhyMax(doc: unknown): number { return failureWhyKey(doc, 'max_chars'); }
/** `failure_why.tail_bytes` — how much of a child's stdout/stderr (each) the recipe wrapper keeps · throws when absent or invalid. */
export function parseFailureWhyTailBytes(doc: unknown): number { return failureWhyKey(doc, 'tail_bytes'); }

/**
 * The repeat identity of a failure why (review core#10.0): the same failure with another pid, duration, count, timestamp or temp id
 * is the SAME failure — the outcome alarm's streak (trigger memo fingerprint) folds those; the raw why still rides on the card.
 * timestamps → <time> · uuids and letter⊕digit tokens of 8+ (temp dirs · run ids · hashes) → <id> · other numbers → #.
 */
export function failureWhyIdentity(why: string): string {
  return why
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/gu, '<time>')
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu, '<id>')
    .replace(/(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/gu, '<id>')
    .replace(/\d+(?:\.\d+)?/gu, '#');
}

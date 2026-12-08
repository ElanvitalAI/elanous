// RUN-FAILURE-REASON (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04): a run that ended at its failure terminal kept NO run-level
// reason (the terminal branch deleted it) — the trigger registry then wrote «graph run failed: ended at failed» and RUN-DOCTOR's
// cards said «no-reason» for two days while the failing node (landing-heal collect) had recorded «set GH_REPO» all along.
// Pure: derive the run's reason from its node records — the last failing node's reason, else the node that routed to the failure
// terminal (its outcome/why), else an explicit NO_REASON marker. Never empty.

/** The explicit marker when nothing in the run says why — the observation gap is said aloud, never silent. */
export const NO_REASON = 'no-reason';

export interface FailureNodeRecord {
  readonly nodeId: string; readonly ok: boolean; readonly output?: unknown; readonly error?: string; readonly reason?: string;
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
  return [n.failure?.message, n.reason, n.error, j?.why, j?.reason, j?.error].map(text).find(Boolean) ?? '';
}

/**
 * The run-level reason of a run that ended at `terminal` (a failure terminal). `nodes` = the run's records in order (the terminal
 * gate's own record last, if any). Returns `<node>: <why>` or `NO_REASON: <node> …` — never an empty string.
 */
export function failedRunReason(nodes: readonly FailureNodeRecord[], terminal: string): string {
  const before = nodes.filter(n => n.nodeId !== terminal);
  const bad = [...before].reverse().find(n => !n.ok);
  if (bad) {
    const why = nodeFailureText(bad);
    return why ? `${bad.nodeId}: ${why}` : `${NO_REASON}: node ${bad.nodeId} failed without a reason`;
  }
  // no failing record: the node before the terminal routed here by its outcome (e.g. {"outcome":"fail"} with exit 0)
  const last = before.at(-1);
  if (!last) return `${NO_REASON}: run ended at ${terminal} before any node ran`;
  const why = nodeFailureText(last);
  if (why) return `${last.nodeId}: ${why}`;
  // TRIGGER-HEALTH-1208: a cleanup node (res-burst-lease `fail` · rail `unlock-fail`) ran ok and routed to the terminal — the cause
  // is the earlier node whose outcome sent the run down the failure path (pool_start {"outcome":"fail"} with exit 0). Name it.
  const cause = before.slice(0, -1).reverse().find(n => FAILURE_OUTCOMES.has(text(lastJson(n.output)?.outcome)));
  if (cause) {
    const causeWhy = nodeFailureText(cause);
    const causeOutcome = text(lastJson(cause.output)?.outcome);
    return causeWhy ? `${cause.nodeId}: ${causeWhy}` : `${cause.nodeId}: outcome ${causeOutcome} (no reason given) → ${last.nodeId} → ${terminal}`;
  }
  const outcome = text(lastJson(last.output)?.outcome);
  return `${NO_REASON}: node ${last.nodeId} routed to ${terminal}${outcome ? ` (outcome ${outcome})` : ''} without a reason`;
}

/** Outcomes that put a run on its failure path (a node that exits 0 but says so in its JSON). */
const FAILURE_OUTCOMES: ReadonlySet<string> = new Set(['fail', 'failed', 'error', 'refused', 'timeout', 'exhausted']);

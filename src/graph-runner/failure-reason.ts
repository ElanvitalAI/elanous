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
  const outcome = text(lastJson(last.output)?.outcome);
  return why ? `${last.nodeId}: ${why}` : `${NO_REASON}: node ${last.nodeId} routed to ${terminal}${outcome ? ` (outcome ${outcome})` : ''} without a reason`;
}

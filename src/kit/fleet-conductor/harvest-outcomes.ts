import { classifyEnvelope, type BatchEnvelopeLite, type FleetConductorPolicy } from './index.js';
import type { BatchRow, GoalRow } from './graph-nodes.js';
import type { GoalOutcome } from './execution-yield.js';

export function allowsEvidenceClose(g: GoalRow): boolean {
  return /without (?:opening )?(?:a )?PR|no[- ]PR/i.test(g.done)
    || !!(g.kind === 'main-red' && g.external && g.why.startsWith('failure-inbox '));
}

export function evidenceCloseInstruction(g: GoalRow): string {
  return allowsEvidenceClose(g) ? `\nIf the done-when permits closing without a PR and the named tests pass, end with: CHILD_RESULT ${g.id} pr=none test-green <tested commit sha, 40 hex> <positive pass count> pass 0 fail\n` : '';
}

/** A successful receipt is required as well as permission in the goal; prose alone is not an output. */
export function evidenceClose(g: GoalRow | undefined, e: BatchEnvelopeLite): boolean {
  if (!g || e.state !== 'done') return false;
  const allowed = allowsEvidenceClose(g);
  const receipt = /^CHILD_RESULT (\S+) pr=none test-green [a-f0-9]{40} [1-9]\d* pass 0 fail$/.exec(e.summary.trim().split('\n').at(-1) ?? '');
  return !!allowed && receipt?.[1] === g.id;
}

// Emitted by the shared ship lifecycle after git confirms zero commits after the pinned base.
export function noChange(e: BatchEnvelopeLite): boolean {
  const receipt = /(?:^|\n| · last reply: )CAPSULE_NO_CHANGE (\S+) base=[a-f0-9]{40}(?:\n|$)/.exec(e.summary.trim());
  return receipt?.[1] === e.id;
}

/** The scene a worker names instead of a pull request: «CHILD_RESULT <cell> pr=none already-on-main <world/scene>». A claim, not a proof. */
export const alreadyOnMain = (e: BatchEnvelopeLite, id: string): string | null =>
  [...e.summary.matchAll(/^CHILD_RESULT (\S+) pr=none already-on-main (\S+\/\S+)/gmu)].filter(m => m[1] === id).at(-1)?.[2] ?? null;

const measured = (n: unknown): number | null => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;

/** Snapshot every goal, including ones whose mutable goal row has disappeared. */
export function harvestOutcomes(b: BatchRow, goals: Record<string, GoalRow>, envelopes: readonly BatchEnvelopeLite[], p: FleetConductorPolicy, now: Date, missing = 'batch finished without an envelope for this goal',
  environment: ReadonlyMap<string, string> = new Map()): GoalOutcome[] {
  return [...new Set(b.goals)].filter(goal => b.state !== 'placed' || envelopes.some(e => e.id === goal) || b.outcomes?.some(r => r.goal === goal)).map(goal => {
    const e = envelopes.find(e => e.id === goal);
    const previous = b.outcomes?.find(r => r.goal === goal);
    if (!e && previous) return previous;
    const g = goals[goal];
    const failure = e ? classifyEnvelope(e.summary, p) : null;
    const cls = environment.has(goal) ? 'environment' : !e ? 'lost' : b.produced?.[goal] || (g?.batch === b.id && g.status === 'done' && g.pr) ? 'pr' : noChange(e) ? 'no-change' : evidenceClose(g, e) ? 'closed-with-evidence'
      : g?.batch === b.id && g.status === 'done' && g.why.startsWith('not opened:') ? 'verified-elsewhere'
      : e.state === 'timeout' ? 'timeout' : e.state === 'refused' ? 'preflight' : p.autopsy.classes.find(c => c.cls === failure?.cls)?.outcome ?? 'agent-fail';
    return { goal, class: cls, reason: e ? e.summary || (e.reason !== 'ok' && e.reason) || `empty envelope summary (${e.state})` : missing,
      wallMin: measured(e?.measurement?.minutes) ?? measured((now.getTime() - Date.parse(b.at)) / 60_000),
      peakRssMb: measured(e?.rssPeakMb) ?? measured(e?.measurement?.rss_mb),
      body: e?.body === 'subagent' || e?.measurement?.driver === 'subagent' ? 'subagent' : 'child-harness',
      ...(e?.residence ? { residence: e.residence } : {}),
      ...(failure && cls !== 'pr' && cls !== 'environment' && cls !== 'no-change' && cls !== 'closed-with-evidence' && cls !== 'verified-elsewhere' ? { failureClass: failure.cls } : {}) };
  });
}

/** Shipping occurs after batch harvest, sometimes on a later tick. Keep that same outcome row current. */
export function updateShippedOutcome(b: BatchRow | undefined, goal: string, result: { ok: true; pr: number; head: string } | { ok: false; detail: string }, branch: string): GoalOutcome | null {
  const row = b?.outcomes?.find(r => r.goal === goal);
  if (!row) return null; // Older batches have no retained envelope; do not invent measurements.
  if (result.ok) {
    row.class = 'pr';
    row.reason = `Shipped to PR #${result.pr} at ${result.head}`;
    delete row.failureClass;
  } else {
    row.class = 'agent-fail';
    row.reason = `HQ ship refused: ${result.detail.slice(0, 300)}; preserved branch ${branch}`;
    row.failureClass = 'hq-ship';
  }
  return row;
}

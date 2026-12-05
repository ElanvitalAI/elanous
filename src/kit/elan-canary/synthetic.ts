// Synthetic-only content/binding check. This does not establish isolation, live input
// provenance, or a canary KPI; it is intentionally not wired to the live row writer.
import { createHash } from 'node:crypto';
// Deliberately local structural type: no dependency on the live observation path.
export interface CanaryEvidence {
  readonly runId: string;
  readonly unitId: string;
  readonly elan: string;
  readonly goalSha256?: string;
  readonly outputSha256?: string;
  readonly terminalSha256?: string;
  readonly verdict?: 'done' | 'failed';
}
import { checkCountSnapshot, checkIncidentClock } from './verify.js';

type Snapshot =
  | { cell: 'incident-clock-p1'; policyText: string }
  | { cell: 'organ-pack-count' | 'cron-trigger-count'; files: readonly { path: string; text: string }[] };
const hash = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Exact synthetic goal; the complete synthetic snapshot is included in the hashed goal. */
export function syntheticGoal(snapshot: Snapshot): string {
  return `elan-canary-synthetic@1\n${JSON.stringify(snapshot)}`;
}

/** The caller supplies the body bytes read from the synthetic terminal event. A digest
 * is a consistency check, not a signature: callers must not treat this as attestation. */
export function checkSyntheticCanary(input: {
  runId: string; unitId: string; elan: string; snapshot: Snapshot;
  goal: string; body: string; evidence: CanaryEvidence;
}): { ok: boolean; reason: string } {
  const fail = (reason: string) => ({ ok: false, reason });
  const { runId, unitId, elan, snapshot, goal, body, evidence } = input;
  if (!runId || !unitId || !elan || goal !== syntheticGoal(snapshot)) return fail('synthetic input mismatch');
  if (evidence.runId !== runId || evidence.unitId !== unitId || evidence.elan !== elan) return fail('terminal identity mismatch');
  if (evidence.verdict !== 'done') return fail('terminal not done');
  const goalSha256 = hash(goal), outputSha256 = hash(body);
  if (!body.trim() || evidence.goalSha256 !== goalSha256 || evidence.outputSha256 !== outputSha256) return fail('terminal bytes mismatch');
  const terminalSha256 = hash(JSON.stringify(['elan-canary-terminal@1', runId, unitId, elan, goalSha256, 'done', outputSha256]));
  if (evidence.terminalSha256 !== terminalSha256) return fail('terminal binding mismatch');
  const check = snapshot.cell === 'incident-clock-p1'
    ? checkIncidentClock(snapshot.policyText, body)
    : checkCountSnapshot(snapshot.cell, snapshot.files, body);
  return check.ok ? { ok: true, reason: 'synthetic check only; no live provenance or KPI' } : fail(check.reason);
}

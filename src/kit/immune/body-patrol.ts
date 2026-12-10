export type BodyKind = 'capsule' | 'ta-pod' | 'hand-tab' | 'harness-child' | 'subagent';
export interface BodyPolicy { bodies: readonly { kind: BodyKind; normal: string; thresholdMinutes: number; owner: string }[] }
export interface BodyRow {
  id: string; kind: BodyKind; host: string; pid: number | null;
  lastProgressAt: string | null; ownerActor: string | null; lease: unknown;
  processState?: 'alive' | 'dead' | 'zombie' | 'unknown';
}
export interface BodyFinding {
  signature: string;
  evidence: { row: BodyRow; observedAt: string; thresholdMinutes: number; policyOwner: string };
  candidate: { action: 'mark-lease-release' | 'exclude-assignment' | 'tkiller-exact-pid'; id: string; host: string; pid: number | null };
}

const classification: Record<BodyKind, { symptom: string; cause: string; action: BodyFinding['candidate']['action'] }> = {
  capsule: { symptom: 'stuck', cause: 'no-progress', action: 'mark-lease-release' },
  'ta-pod': { symptom: 'orphan', cause: 'owner-absent', action: 'exclude-assignment' },
  'hand-tab': { symptom: 'stuck', cause: 'no-progress', action: 'exclude-assignment' },
  'harness-child': { symptom: 'orphan', cause: 'owner-absent', action: 'tkiller-exact-pid' },
  subagent: { symptom: 'stuck', cause: 'no-progress', action: 'exclude-assignment' },
};

export function patrolBodies(input: { policy: BodyPolicy; actors: readonly { id: string; alive: boolean }[]; workers: readonly BodyRow[]; now: string; zone: string }): { findings: BodyFinding[]; incomplete: string[] } {
  const findings: BodyFinding[] = [];
  const incomplete: string[] = [];
  const now = Date.parse(input.now);
  for (const row of input.workers) {
    if (row.ownerActor && input.actors.some(actor => actor.id === row.ownerActor && actor.alive)) continue;
    const policy = input.policy.bodies.find(body => body.kind === row.kind);
    const progress = row.lastProgressAt === null ? NaN : Date.parse(row.lastProgressAt);
    if (!policy || !Number.isFinite(policy.thresholdMinutes) || policy.thresholdMinutes <= 0 || !Number.isFinite(progress) || !Number.isFinite(now) || progress > now) {
      incomplete.push(`Observation incomplete for ${row.kind} ${row.id}.`);
      continue;
    }
    let rule = classification[row.kind];
    if (row.kind === 'hand-tab' || row.kind === 'subagent') {
      if (row.processState === 'dead') {
        rule = { symptom: 'dead', cause: 'process-dead', action: 'exclude-assignment' };
      } else if (row.processState === 'zombie' && row.kind === 'subagent') {
        rule = { symptom: 'zombie', cause: 'process-zombie', action: 'tkiller-exact-pid' };
      } else if (row.processState !== 'alive') {
        incomplete.push(`Observation incomplete for ${row.kind} ${row.id}: process state unknown.`);
        continue;
      } else if (now - progress < policy.thresholdMinutes * 60_000) continue;
    } else if (now - progress < policy.thresholdMinutes * 60_000) continue;
    if (rule.action === 'tkiller-exact-pid' && (!Number.isSafeInteger(row.pid) || (row.pid ?? 0) <= 0 || !row.host)) {
      incomplete.push(`Observation incomplete for ${row.kind} ${row.id}: exact PID or host missing.`);
      continue;
    }
    findings.push({ signature: `${input.zone}:body.${row.kind}.${rule.symptom}:${rule.cause}`, evidence: { row: { ...row }, observedAt: input.now, thresholdMinutes: policy.thresholdMinutes, policyOwner: policy.owner }, candidate: { action: rule.action, id: row.id, host: row.host, pid: row.pid } });
  }
  return { findings, incomplete };
}

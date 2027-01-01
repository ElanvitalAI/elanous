import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { loadLeasesStrict, resRoot } from '../../res-graphs/burst.js';
import { recallForSignature } from '../immune/memory-ledger.js';
import { replayVerifier } from '../immune/vaccine.js';
import { checkTreatment } from '../immune/treg.js';
import type { Treatment } from '../immune/types.js';
import type { BatchRow, ConductorDeps, Ledger } from './graph-nodes.js';
import { isWindowsHost } from '../host-readiness/windows.js';

/** Silence is a signal, not proof that a physical worker has stopped. */
export function physicalWindows(d: ConductorDeps, b: BatchRow): boolean {
  const tags = d.ports.hostTags?.(b.host);
  return !!tags && isWindowsHost(tags) && tags.includes('billing:owned');
}

export const antigen = 'host.dead-but-ready';
export interface Replacement {
  source: string;
  batch: string;
  detectedAt: string;
  memory: string;
}

// An unreadable mission receipt alone never releases a hand. The latest lease
// must have been running at placement and stopped after the last known reply.
export function stoppedDuring(d: ConductorDeps, b: BatchRow): boolean {
  if (!d.seatState || b.gateway || b.proofRequest) return false;
  const leases = loadLeasesStrict(resRoot(d.seatState)).filter(l => l.host === b.host);
  const latest = leases.sort((a, z) => Date.parse(z.requestedAt) - Date.parse(a.requestedAt))[0];
  if (latest?.local || latest?.owner || latest?.state !== 'stopped' || !latest.startedAt || !latest.stoppedAt) return false;
  const stopped = Date.parse(latest.stoppedAt);
  return Date.parse(latest.requestedAt) <= Date.parse(latest.startedAt) && Date.parse(latest.startedAt) <= Date.parse(b.at)
    && stopped > Math.max(Date.parse(b.at), Date.parse(b.lastReplyAt ?? b.at)) && stopped <= +d.now;
}

export function replacementGuard(d: ConductorDeps, ledger: Ledger, b: BatchRow, priorInTick: number) {
  const policy = parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/immune.yaml'), 'utf8'));
  const recipe = policy.antigens.find((r: { id: string }) => r.id === antigen);
  const treatment: Treatment = { ...recipe.first_aid, target: b.host };
  const hit = recallForSignature({ zone: 'host', antigen, cause: 'lease-stopped', target: b.host },
    dirname(dirname(d.dir)), +d.now);
  if (hit.kind !== 'hit') return { memory: hit.kind, allow: false, reason: 'memory-' + hit.kind };
  const { grade, treatment: learned, simReplaySha } = hit.row.body;
  const memory = hit.kind;
  if (grade !== 'auto') return { memory, allow: false, reason: grade };
  if (treatment.grade !== 'auto' || treatment.action !== 're-place' || treatment.undo !== 'cancel-replacement'
      || learned.action !== treatment.action || learned.undo !== treatment.undo) {
    return { memory, allow: false, reason: 'recipe-mismatch' };
  }
  if (!simReplaySha || !(d.verifyReplay ?? replayVerifier())(simReplaySha)) {
    return { memory, allow: false, reason: 'replay-unverified' };
  }
  const priorInWindow = Object.values(ledger.batches)
    .filter(x => x.replacementAttempted && x.lostAt && +d.now - Date.parse(x.lostAt) < d.policy.infraFailure.hostCooldownMin * 60_000)
    .map(x => ({ target: x.host, action: treatment.action }));
  const verdict = checkTreatment(treatment, {
    policy, owner: recipe.owner, action: { id: 're-place', destructive: false },
    target: { id: b.host, classes: [] }, priorInWindow, priorInTick,
  });
  return { memory, allow: verdict.allow, reason: verdict.reason };
}

export function handoff(d: ConductorDeps, batch: string, reason: string): boolean {
  const { from, to } = d.policy.cards;
  try { return d.ports.mail(`${antigen}:${batch}`, from, to, `${antigen} · ${batch} · ${reason}. Check the lease and replacement.`); }
  catch { return false; }
}

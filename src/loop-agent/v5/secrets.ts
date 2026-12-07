// Elan secrets — lease NAMES in, lease HANDLES out; a value never passes through the Elan (RFC §5 S1 · 대표 21:2x «secret 주입»).
// Production binding: `eln secret lease <id> --to <config-dir>` (src/secret/static-lease.ts) into the Elan's own config dir ·
// revoke at cleanse. The receipt counts leases and revokes; it never carries a value (only the lease id).
import type { DecisionLedger } from '../../decisions/decision-ledger.js';
import { issueStaticLease, revokeStaticLeases } from '../../secret/static-lease.js';

export interface ElanLease { readonly name: string; readonly leaseId: string }

export interface SecretLeaseRequest {
  readonly elan: string;
  readonly template: string;
  readonly area: string;
  readonly names: readonly string[];
}

export interface SecretLeasePort {
  /** Raise one credential card and return its ID. The world offers the lease on a later wake. */
  request?(input: SecretLeaseRequest): Promise<string>;
  lease(name: string, ttlMin: number): Promise<ElanLease | { readonly refused: string }>;
  /** true = revoked (or already gone) · false = it may still exist (= residue). */
  revoke(lease: ElanLease): Promise<boolean>;
}

/** Leases into one config dir (the Elan's) through the static-lease vault path. */
export function staticLeaseSecretPort(configDir: string): SecretLeasePort {
  return {
    async lease(name, ttlMin) {
      const r = await issueStaticLease({ id: name, to: configDir, ttlMs: ttlMin * 60_000 });
      return r.ok ? { name, leaseId: r.record.leaseId } : { refused: `${name}: ${r.reason}` };
    },
    async revoke(lease) {
      const r = await revokeStaticLeases({ leaseId: lease.leaseId });
      if (!Array.isArray(r)) return r.reason === 'not-found';
      return r.every(x => x.result !== 'pending');
    },
  };
}

/** The card records a decision only. The world must still offer the named lease. */
export function requestSecretLeaseCard(ledger: Pick<DecisionLedger, 'raiseOnce'>, request: SecretLeaseRequest): string {
  const { elan, template, area, names } = request;
  const ref = `elan-secret-lease:${JSON.stringify([template, area, [...names].sort()])}`;
  const label = names.join(', ');
  return ledger.raiseOnce({
    title: `Offer a credential lease for ${template}: ${label}`.slice(0, 120),
    category: 'scope',
    scqa: { s: `Elan ${elan} is waiting for a credential lease.`, c: `The world has not offered ${label}. The task is paused before any worker starts.` },
    options: [
      { key: 'a', label: 'Offer lease', consequence: 'Make the scoped lease available through the world guide, then wake the Elan.' },
      { key: 'b', label: 'Decline', consequence: 'Leave the task paused.' },
    ],
    recommendation: { skipped: true, reason: 'Credential access requires a human decision.' },
    raisedBy: { agent: `elan:${elan}` },
    refs: [ref],
  }, ref).id;
}

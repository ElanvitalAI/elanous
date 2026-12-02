// Elan secrets — lease NAMES in, lease HANDLES out; a value never passes through the Elan (RFC §5 S1 · 대표 21:2x «secret 주입»).
// Production binding: `eln secret lease <id> --to <config-dir>` (src/secret/static-lease.ts) into the Elan's own config dir ·
// revoke at cleanse. The receipt counts leases and revokes; it never carries a value (only the lease id).
import { issueStaticLease, revokeStaticLeases } from '../../secret/static-lease.js';

export interface ElanLease { readonly name: string; readonly leaseId: string }

export interface SecretLeasePort {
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

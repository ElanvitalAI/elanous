import type { HostFact } from './types.js';
import { isSpotFact } from './spot-fact.js';

/** SPOT-BOOT-REPO-MISSING-QUARANTINE: placement lanes that must not see a spot before its boot push probe passes. */
export const REPO_MISSING_QUARANTINE_AFTER = 2;

/** Pure: only a spot with a recorded repository failure leaves placement.
 *  Permanent hosts and an absent or unfinished probe keep their existing admission. */
export function bootPushBlocks(f: Pick<HostFact, 'host' | 'preemptible' | 'bootPush' | 'repoMissingStreak'> & { readonly tags?: readonly string[] }): string | null {
  if (!isSpotFact(f)) return null;
  if ((f.repoMissingStreak ?? 0) > 0 || f.bootPush === 'missing') return 'repository does not exist';
  return null;
}

/** Pure: N consecutive repository-missing failures quarantine the host (`off`) and ask GUARDIAN for a replacement. */
export function repoMissingQuarantine(streak: number, after = REPO_MISSING_QUARANTINE_AFTER): { state: 'off'; replace: true } | null {
  return streak > 0 && streak >= after ? { state: 'off', replace: true } : null;
}

export interface RepoMissingQuarantineRecord { readonly host: string; readonly state: 'off'; readonly replace: true; readonly reason: string }

/** Pure: hosts whose recorded streak reached N. The caller writes one `off` row each; this never touches a ledger. */
export function repoMissingQuarantineRecords(
  hosts: readonly Pick<HostFact, 'host' | 'repoMissingStreak'>[],
  after = REPO_MISSING_QUARANTINE_AFTER,
): RepoMissingQuarantineRecord[] {
  return hosts.flatMap(h => {
    const q = repoMissingQuarantine(h.repoMissingStreak ?? 0, after);
    return q ? [{ host: h.host, ...q, reason: 'repository does not exist' }] : [];
  });
}

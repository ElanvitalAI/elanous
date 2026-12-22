export type MissionDoor = 'native' | 'relay' | 'none';

export interface MissionDoorDecision {
  door: MissionDoor;
  why: string;
}

export function missionDoorFor(facts: {
  nativeLogin: boolean;
  relayCli: boolean;
  relayUrl: string | null;
  relayEnabled: boolean;
  /** why `relayCli` is false: which fact is missing */ relayWhy?: string;
}): MissionDoorDecision {
  if (facts.nativeLogin) return { door: 'native', why: 'Codex and GitHub authenticated' };
  if (!facts.relayEnabled) return { door: 'none', why: 'mission relay disabled by policy' };
  if (!facts.relayCli) return { door: 'none', why: facts.relayWhy ?? 'HQ relay check did not pass on this host' };
  if (!facts.relayUrl) return { door: 'none', why: 'HQ relay is not serving' };
  return { door: 'relay', why: 'worker supports HQ relay and HQ is serving' };
}

export type MissionLaunch = { agent: string; /** the codex login the mission must run on */ account?: string } | { agent: 'acp-hq-relay'; relayUrl: string; /** hq_relay backend drawn on HQ */ backend?: string };
export type RelayPreparation = { ok: true; url: string } | { ok: false; why: string };

/** The HQ ledger row of a static lease, as much as the relay door reads (src/secret/static-lease.ts StaticLeaseRecord · no value). */
export interface RelayLeaseRow { id: string; target: string; expiresAt: string; revokedAt?: string; revokePending?: boolean }

/** Pure: does this host hold a lease of `item` that lasts at least `needMs` more? */
export function relayLeaseLive(f: { leases: readonly RelayLeaseRow[]; item: string; host: string; nowMs: number; needMs: number }): boolean {
  const host = f.host.toLowerCase();
  return f.leases.some(l => l.id === f.item && l.target.toLowerCase() === host && !l.revokedAt && !l.revokePending
    && Date.parse(l.expiresAt) - f.nowMs >= f.needMs);
}

/** BRAIN-RELAY-SOURCE-MISSING (pure): may a relay mission start on `host`? The renewal CLI is the writer; when it refuses (a spot
 *  host is never in the static allow-list — its relay token is the guardian's onboarding lease, `relay_leases`), an active lease of
 *  the same item for this host that outlives the mission deadline is enough. Anything else = the capsule path, with the reason. */
export function relayPreparationFor(f: {
  url: string | null; renewed: boolean; leases: readonly RelayLeaseRow[]; item: string; host: string; nowMs: number; needMs: number;
}): RelayPreparation {
  if (!f.url) return { ok: false, why: 'HQ relay is not serving' };
  if (f.renewed) return { ok: true, url: f.url };
  return relayLeaseLive(f) ? { ok: true, url: f.url } : { ok: false, why: 'HQ relay lease renewal failed' };
}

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
}): MissionDoorDecision {
  if (facts.nativeLogin) return { door: 'native', why: 'Codex and GitHub authenticated' };
  if (!facts.relayEnabled) return { door: 'none', why: 'mission relay disabled by policy' };
  if (!facts.relayCli) return { door: 'none', why: 'worker mission CLI lacks HQ relay support' };
  if (!facts.relayUrl) return { door: 'none', why: 'HQ relay is not serving' };
  return { door: 'relay', why: 'worker supports HQ relay and HQ is serving' };
}

export type MissionLaunch = { agent: 'codex' } | { agent: 'acp-hq-relay'; relayUrl: string };
export type RelayPreparation = { ok: true; url: string } | { ok: false; why: string };

/** The HQ ledger row of a static lease, as much as the relay door reads (src/secret/static-lease.ts StaticLeaseRecord · no value). */
export interface RelayLeaseRow { id: string; target: string; expiresAt: string; revokedAt?: string; revokePending?: boolean }

/** BRAIN-RELAY-SOURCE-MISSING (pure): may a relay mission start on `host`? The renewal CLI is the writer; when it refuses (a spot
 *  host is never in the static allow-list — its relay token is the guardian's onboarding lease, `relay_leases`), an active lease of
 *  the same item for this host that outlives the mission deadline is enough. Anything else = the capsule path, with the reason. */
export function relayPreparationFor(f: {
  url: string | null; renewed: boolean; leases: readonly RelayLeaseRow[]; item: string; host: string; nowMs: number; needMs: number;
}): RelayPreparation {
  if (!f.url) return { ok: false, why: 'HQ relay is not serving' };
  if (f.renewed) return { ok: true, url: f.url };
  const host = f.host.toLowerCase();
  const live = f.leases.filter(l => l.id === f.item && l.target.toLowerCase() === host && !l.revokedAt && !l.revokePending
    && Date.parse(l.expiresAt) - f.nowMs >= f.needMs);
  return live.length ? { ok: true, url: f.url } : { ok: false, why: 'HQ relay lease renewal failed' };
}

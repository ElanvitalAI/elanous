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

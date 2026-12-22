import { capabilityView } from '../host-readiness/capability.js';
import { isSpotFact } from '../resource-facts/spot-fact.js';
import type { HostFact } from '../resource-facts/types.js';
import { missionDoorFor, type MissionDoorDecision } from './mission-door.js';

// HEAL is the only probe writer. A missing or withdrawn measurement closes this door.
export function missionPad(f: HostFact | undefined, relayEnabled: boolean, relayUrl: string | null,
  now = Date.now(), relayOnly = false, relayToken?: () => boolean): MissionDoorDecision {
  if (!f || f.health !== 'healthy') return { door: 'none', why: 'Guardian host unavailable' };
  const view = capabilityView(f, now);
  if (!relayOnly && view.bundles.includes('B-MISSION')) return { door: 'native', why: 'Guardian mission bundle ready' };
  if (!view.bundles.includes('B-FLEET')) return { door: 'none', why: 'Guardian fleet bundle unavailable' };
  const has = (id: string) => view.capabilities.includes(id);
  if (has('relay_status')) return missionDoorFor({ nativeLogin: false, relayCli: true, relayEnabled, relayUrl });
  // One closed door, four causes (12-22 13:03 all read «CLI lacks support»): say which, and whether the host holds a relay token.
  const m = view.meta.capability.relay_status;
  const check = !isSpotFact(f) ? 'HQ relay is checked on spot hosts only, and this host is not one'
    : !m?.fresh ? 'HQ relay check on this host is missing or stale' : 'HQ relay status check failed on this host';
  const token = relayToken ? ` · ${relayToken() ? 'its relay token lease is live' : 'it holds no live relay token lease'}` : '';
  return missionDoorFor({ nativeLogin: false, relayCli: false, relayWhy: check + token, relayEnabled, relayUrl });
}

/** One measured body bundle is enough: a capsule or subagent (B-FLEET) or a mission (B-MISSION). */
export function bodyOpen(f: HostFact | undefined, now = Date.now()): boolean {
  if (!f || f.health !== 'healthy') return false;
  const { bundles } = capabilityView(f, now);
  return bundles.includes('B-FLEET') || bundles.includes('B-MISSION');
}

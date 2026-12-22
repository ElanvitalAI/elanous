import { capabilityView } from './capability.js';

type Host = Parameters<typeof capabilityView>[0] & { health?: string };
type View = (f: Host, now: number) => { tier: string; bundles: readonly string[] };

/** Has a live SPOT been measured running a mission on its own Codex login or lease (B-MISSION needs codex_mirror), without the HQ relay?
 *  A fixed server's login says nothing about the next spot: a new spot gets only the relay token and the OpenRouter lease. */
export const directBrain = (hosts: readonly Host[], now = Date.now(), view: View = capabilityView): boolean =>
  hosts.some(f => { if (f.health !== 'healthy') return false; const v = view(f, now); return v.tier === 'spot' && v.bundles.includes('B-MISSION'); });

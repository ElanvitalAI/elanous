// DESKTOP-MAIN-BUNDLE-BUN-IMPORT — host-key helpers split out of world-discover.ts (re-exported there, behaviour unchanged) so
// that world-register.ts → localWorldHost() (used by the desktop browser session actor) no longer drags world-discover's
// schedule/intake/release/land-graph chain into the desktop main bundle (target node).
import { hostname } from 'node:os';

export interface HostLike { host: string; aliases?: string[]; seat?: string; lastHeartbeatMs: number }

export function normalizeHost(name: string | undefined | null, hosts: readonly HostLike[]): string | null {
  if (!name) return null;
  const lc = name.toLowerCase(); const shortLc = lc.split('.')[0]!;
  const hit = hosts.find(h => h.host.toLowerCase() === lc || h.host.toLowerCase() === shortLc || (h.aliases ?? []).some(a => a.toLowerCase() === lc || a.toLowerCase() === shortLc));
  return hit?.host ?? name;
}

/** The host-registry key for this machine, else the short hostname. */
export function localHostKey(hosts: readonly HostLike[], machine: string = hostname()): string {
  return normalizeHost(machine, hosts) === machine ? machine.split('.')[0]! : normalizeHost(machine, hosts)!;
}

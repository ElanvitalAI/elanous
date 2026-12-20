// SPOT-DIRECT-BATCH-NO-HARVEST (0.4.21 · 12-20 canary 5: spot 57b207d0 implemented with a real brain → commit bd64ffb on a local
// self-impl branch, but the spot has no gh, so its draft PR failed · the direct `eln fleet batch` path has no conductor harvest
// (SPOT-SHIP-VIA-HQ) → the work stranded on a host that is taken back).
// A spot host = the resource fact `preemptible` (the guardian's spot row) or the `spot-` name every spot is launched with
// (the same rule as bootPushBlocks). Only the fleet conductor ships a spot's branch through HQ, so a direct batch refuses one.
import { resourceFacts } from './facts.js';
import type { HostFact } from './types.js';

const short = (h: string): string => h.trim().toLowerCase().split('.')[0] ?? '';

/** Pure: is `host` a spot, by the facts given (and the `spot-` name). */
export function isSpotHost(host: string, facts: readonly Pick<HostFact, 'host' | 'preemptible'>[]): boolean {
  const key = short(host);
  if (!key) return false;
  if (key.startsWith('spot-')) return true;
  return facts.some(f => short(f.host) === key && f.preemptible === true);
}

/** The live predicate (resource facts read once per call site · unreadable facts → the name rule alone). */
export function liveSpotHost(): (host: string) => boolean {
  let facts: readonly Pick<HostFact, 'host' | 'preemptible'>[] | null = null;
  return (host) => {
    if (facts === null) { try { facts = resourceFacts().hosts; } catch { facts = []; } }
    return isSpotHost(host, facts);
  };
}

/** The refusal line a direct batch writes for a code goal whose capsule would run on a spot. */
export function spotNoHarvestLine(host: string): string {
  return `SPOT-DIRECT-BATCH-NO-HARVEST: ${host} is a spot host — a direct batch has no HQ harvest, so its commit would strand there (no gh on a spot) · launch it through the fleet conductor (SPOT-SHIP-VIA-HQ)`;
}

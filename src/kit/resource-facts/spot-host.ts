// SPOT-DIRECT-BATCH-NO-HARVEST (0.4.21 · 12-20 canary 5: spot 57b207d0 implemented with a real brain → commit bd64ffb on a local
// self-impl branch, but the spot has no gh, so its draft PR failed · the direct `eln fleet batch` path has no conductor harvest
// (SPOT-SHIP-VIA-HQ) → the work stranded on a host that is taken back).
// A spot host = the ledger row's `preemptible` flag or `billing:spot` tag (spot-fact.ts · HOST-CLASS-FROM-LEDGER — never the name).
// Only the fleet conductor ships a spot's branch through HQ, so a direct batch refuses one.
import { resourceFacts } from './facts.js';
import { isSpotFact } from './spot-fact.js';
import type { HostFact } from './types.js';

const short = (h: string): string => h.trim().toLowerCase().split('.')[0] ?? '';

/** Pure: is `host` a spot, by the ledger facts given. */
export function isSpotHost(host: string, facts: readonly (Pick<HostFact, 'host' | 'preemptible'> & { readonly tags?: readonly string[] })[]): boolean {
  const key = short(host);
  if (!key) return false;
  return facts.some(f => short(f.host) === key && isSpotFact(f));
}

/** The live predicate (resource facts read once per call site · unreadable facts → no host is known as a spot). */
export function liveSpotHost(): (host: string) => boolean {
  let facts: readonly Pick<HostFact, 'host' | 'preemptible' | 'tags'>[] | null = null;
  return (host) => {
    if (facts === null) { try { facts = resourceFacts().hosts; } catch { facts = []; } }
    return isSpotHost(host, facts);
  };
}

/** The refusal line a direct batch writes for a code goal whose capsule would run on a spot. */
export function spotNoHarvestLine(host: string): string {
  return `SPOT-DIRECT-BATCH-NO-HARVEST: ${host} is a spot host — a direct batch has no HQ harvest, so its commit would strand there (no gh on a spot) · launch it through the fleet conductor (SPOT-SHIP-VIA-HQ)`;
}

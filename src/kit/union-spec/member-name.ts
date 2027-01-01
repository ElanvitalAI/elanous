import type { Shard } from '../../worker/map-reduce.js';
import type { UnionSpec } from './types.js';

/** Prefer the logical participant supplied by the scheduler, never the execution body.
 * Some auxiliary map tasks have no part; their document body is their identity. */
export function memberName(spec: UnionSpec, pool: string, participant?: string): string {
  // Generator and verifier are distinct roles even if their bodies coincide.
  if (spec.spec.topology.pattern === 'generator-verifier' && (participant === 'make' || participant === 'verify')) return participant;
  return participant || pool;
}

/** Names describe the actual divided parts, not the body that happens to execute them. */
export function dividedPartNames(shards: readonly Shard[]): Map<string, string> {
  const openings = shards.map(({ payload }) => {
    const value = typeof payload === 'string' ? payload : Array.isArray(payload) ? payload.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') : JSON.stringify(payload) ?? '';
    const text = value.replace(/\s+/gu, ' ').trim();
    return Array.from(text).slice(0, 40).join('').trimEnd() || 'part';
  });
  const used = new Set<string>();
  return new Map(shards.map((shard, index) => {
    const opening = openings[index]!;
    let name = opening, number = 1;
    while (used.has(name)) {
      const suffix = ` ${++number}`;
      name = Array.from(opening).slice(0, 40 - suffix.length).join('').trimEnd() + suffix;
    }
    used.add(name);
    return [shard.id, name];
  }));
}

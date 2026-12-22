import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';

const key = (s: string) => s.trim().toUpperCase();

function loadDoors(read: (file: string) => ReturnType<typeof parse>) {
  const policy = read('order-receipt.yaml');
  const prefixes: string[] = policy.act_ref_prefixes;
  if (!Array.isArray(prefixes) || !prefixes.length || !prefixes.every(p => typeof p === 'string' && /^[a-z][a-z-]*:$/.test(p)))
    throw new Error('Invalid order receipt prefixes');
  const source = (file: string) => {
    if (typeof file !== 'string' || !/^(doors\/)?[a-z-]+\.yaml$/.test(file)) throw new Error('Invalid order door source');
    return read(file);
  };
  const owners = new Map<string, Set<string>>();
  function add(owner: string, id: string) {
    if (typeof owner !== 'string' || !key(owner) || !id.trim()) throw new Error('Invalid order door owner or id');
    const doors = owners.get(key(owner)) ?? new Set<string>();
    doors.add(id);
    owners.set(key(owner), doors);
  }
  const organs: Record<string, { decisions?: Record<string, { owner: string }> }> = source(policy.organ_doors_from).organs;
  for (const organ of Object.values(organs))
    for (const [id, decision] of Object.entries(organ.decisions ?? {})) add(decision.owner, id);
  const { door } = source(policy.lever_doors_from);
  if (!prefixes.includes(door.ref_namespace)) throw new Error('Missing lever namespace');
  const levers = new Set(Object.keys(door.intents));
  for (const id of levers) add(door.owner, id);
  return { owners, prefixes, levers, leverPrefix: String(door.ref_namespace), leverOwner: key(door.owner) };
}

function stamp(file: string) {
  try { return statSync(file, { bigint: true }).mtimeNs; }
  catch { return null; }
}

function createReader(root: string) {
  let cache: { stamps: Map<string, bigint | null>; value: ReturnType<typeof loadDoors> | null } | undefined;
  return () => {
    if (cache && [...cache.stamps].every(([file, time]) => stamp(file) === time)) return cache.value;
    const stamps = new Map<string, bigint | null>();
    let file = '';
    try {
      const value = loadDoors(name => {
        file = join(root, name);
        stamps.set(file, stamp(file));
        return parse(readFileSync(file, 'utf8'));
      });
      cache = { stamps, value };
    } catch (error) {
      // Remember failed inputs too, so each inbox pass stays quiet until a file changes.
      cache = { stamps, value: null };
      try { debug.log('msg', 'order-doors.policy-unreadable', { file, error: String(error) }, { level: 'warn' }); }
      catch { /* Logging must not block mail. */ }
    }
    return cache.value;
  };
}

const liveReader = createReader(join(import.meta.dir, '../../graphs/policies'));
const scopedReader = new AsyncLocalStorage<typeof liveReader>();
const registry = () => (scopedReader.getStore() ?? liveReader)();

/** Isolate a simulation's policies across the post gate and asynchronous inbox pass. */
export function withOrderDoorPolicies<T>(root: string, run: () => T): T {
  return scopedReader.run(createReader(root), run);
}

export function doorsFor(address: string): Set<string> | null {
  const doors = registry()?.owners.get(key(address));
  return doors ? new Set(doors) : null;
}

/** Who owns an act. A lever is owned under its own namespace, so it is not an `act:`. */
export function actOwner(act: string): string | null {
  const doors = registry();
  if (!doors) return null;
  return [...doors.owners].find(([, acts]) => acts.has(act) && !doors.levers.has(act))?.[0] ?? null;
}

/** All named doors must belong to the receiver. A lever may carry a trailing argument. */
export function orderRef(to: string, refs: readonly string[] = []) {
  const doors = registry();
  if (!doors) return null;
  const { prefixes, leverPrefix, levers, leverOwner, owners } = doors;
  let first: string | undefined;
  for (const ref of refs) {
    const prefix = prefixes.find(p => ref.startsWith(p));
    if (!prefix) continue;
    const value = ref.slice(prefix.length);
    const lever = prefix === leverPrefix;
    const id = lever ? value.split(':')[0]! : value;
    if (lever ? key(to) !== leverOwner || !levers.has(id) : !owners.get(key(to))?.has(id))
      return { id, owned: false };
    first ??= id;
  }
  return first === undefined ? null : { id: first, owned: true };
}

import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { acquireLease, leaseHolder, releaseLease, renewLease } from '../homeostasis/lease.js';
import type { Action } from '../../judge-butler/body.js';
import { withOpsValues } from '../ops-values/reader.js';

/** CAPACITY-OPS-VALUES: k_max · cells_per_shard = the YAML default with the ledger overlay (`eln ops-value set judge-butler-shards.yaml#k_max …`). */
export function shardPolicy(raw: any = withOpsValues('judge-butler-shards.yaml', parse(readFileSync(new URL('../../../graphs/policies/judge-butler-shards.yaml', import.meta.url), 'utf8')))) {
  const positive = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) ? Math.max(1, n) : 1;
  return { perShard: positive(raw?.cells_per_shard), kMax: positive(raw?.k_max), ttlMin: positive(raw?.lease_minutes) };
}

export function shardCount(demand: number, { perShard, kMax } = shardPolicy()) {
  return Math.min(kMax, Math.ceil(demand / perShard));
}

export function decisionShards(root: string, version: string, demand: number, clock: () => number, decidedK?: number) {
  const { perShard, kMax, ttlMin } = shardPolicy();
  const k = Math.max(1, Math.min(kMax, decidedK ?? shardCount(demand, { perShard, kMax, ttlMin })));
  const run = randomUUID();
  const workers = Array.from({ length: k }, (_, index) => ({ index, claimed: 0, busy: 0, lost: 0, signed: 0 }));
  const hash = (cell: string) => createHash('sha256').update(JSON.stringify([version, cell])).digest();
  const owner = (cell: string) => hash(cell).readUInt32BE() % k;
  // The key never includes k or the worker. Resizing and overlapping ticks contend on the same grant.
  const leaseDir = (key: string) => join(root, 'decision-leases', key.slice(0, 2));
  function writing(token: { key: string; holder: string }) {
    return leaseHolder(leaseDir(token.key), token.key, new Date(clock()))?.holder === token.holder;
  }
  function claim(cell: string, index: number) {
    if (owner(cell) !== index) throw new Error('Wrong decision shard');
    const row = workers[index]!;
    const key = hash(cell).toString('hex');
    const dir = leaseDir(key);
    const holder = run + '.' + index;
    const grant = acquireLease(dir, key, holder, ttlMin, new Date(clock()));
    if (!grant.ok) { row.busy++; return null; }
    row.claimed++;
    return {
      token: { key, holder },
      fence() {
        // renewLease alone permits an expired, uncontested token. Reject that case too.
        const now = new Date(clock());
        const live = leaseHolder(dir, key, now);
        if (live?.gen === grant.gen && live.holder === holder && renewLease(dir, key, holder, grant.gen, ttlMin, now).ok) return true;
        row.lost++;
        return false;
      },
      release() { releaseLease(dir, key, holder, grant.gen); },
    };
  }

  // Preserve action barriers (vetoes, hands, evidence). Within each sign pass every
  // shard drains its own ordered queue without waiting for another shard's batch.
  async function dispatch(actions: Action[], execute: (batch: Action[], index: number) => Promise<void>, tier: (action: Action) => string | undefined = () => undefined) {
    const seen = new Set<string>();
    for (let start = 0; start < actions.length;) {
      const signing = actions[start]!.kind === 'sign';
      const value = tier(actions[start]!);
      const buckets = new Map<number, Action[]>();
      while (start < actions.length && (actions[start]!.kind === 'sign') === signing && tier(actions[start]!) === value) {
        const action = actions[start++]!;
        const index = action.kind === 'sign' ? owner(action.cell) : 0;
        if (action.kind === 'sign') {
          if (seen.has(action.cell)) continue;
          seen.add(action.cell);
        }
        const batch = buckets.get(index) ?? [];
        batch.push(action);
        buckets.set(index, batch);
      }
      await Promise.all([...buckets].map(([index, batch]) => execute(batch, index)));
    }
  }
  return { claim, writing, dispatch, report: { demand, perShard, kMax, k, workers } };
}
export type CellGrant = NonNullable<ReturnType<ReturnType<typeof decisionShards>['claim']>>;

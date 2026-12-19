import settings from '../../../../graphs/policies/resource-state-quick.yaml';
import { foldAllocations, usdOf } from '../../../allocation/fold.js';
import { existsSync, readFileSync, utimesSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from '../../../resource-ledger/compact.js';
import { readResourceLedger, recordAllocEvents, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { lastRoomViewRead, resetRoomViewMemory, roomViewMemoPath } from '../../../resource-ledger/room-view.js';
import { liveWorldDigest, readWorldHostBrains } from '../../../resource-ledger/world-summary.js';
import type { SimWorldScenario } from '../types.js';

export function proveRotation(root: string) {
  const path = resourceLedgerPath(root);
  const policy = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
  const fixture = settings.proof;
  const now = new Date(fixture.at);
  const at = now.toISOString();
  const patch = (meta: Record<string, string>) => recordWorldEvents([{
    event: 'world-actor', at, by: 'OP', actor: { id: 'process:proof', kind: 'process', mode: 'owner', meta },
  }], path);
  resetRoomViewMemory();
  patch({ ownerFact: 'kept' });
  const billedAt = fixture.billed_at;
  const id = 'proof-cost';
  const usd = fixture.usd;
  recordAllocEvents(path, [
    { event: 'alloc.reserve', id, at: billedAt, who: { kind: 'seat', id: 'OP', source: 'env:ELANOUS_TRACK', chain: [] },
      purpose: { kind: 'work' }, resource: { type: 'host', host: id, cpuSlots: fixture.cpu_slots }, amount: {}, ttlMs: fixture.ttl_ms, consumer: 'test' },
    { event: 'alloc.release', id, at: billedAt, by: 'OP', usage: { basis: 'caller', usd } },
  ]);
  const first = liveWorldDigest(now, path);
  const built = !!first && existsSync(roomViewMemoPath(path));
  resetRoomViewMemory();
  const hit = !!liveWorldDigest(now, path) && lastRoomViewRead() === null;
  const prefix = readFileSync(path);
  resetRoomViewMemory();
  patch({ second: 'kept' });
  readWorldHostBrains(now, path);
  const read = lastRoomViewRead();
  const tail = read?.source === 'memo' && read.fromBytes === prefix.length && read.tailBytes === readFileSync(path).length - prefix.length;
  let original: Buffer = Buffer.alloc(0);
  const report = compactResourceLedger(path, { ...policy, minBytes: fixture.min_bytes }, now, { beforeLock() {
    patch({ concurrent: 'kept' });
    original = readFileSync(path);
  } });
  const archive = report.archive;
  const gzip = !!archive && gunzipSync(readFileSync(archive)).equals(original);
  const live = readResourceLedger(path);
  const monthly = foldAllocations(live, now).some(row => row.id === id && usdOf(row) === usd);
  const [checkpoint, race] = live.filter(e => e.event === 'world-actor');
  const merged = checkpoint?.event === 'world-actor' && checkpoint.checkpointCreatedAt === at
    && checkpoint.actor.meta?.ownerFact === 'kept' && checkpoint.actor.meta?.second === 'kept'
    && race?.event === 'world-actor' && race.actor.meta?.concurrent === 'kept';
  const refreshed = !!liveWorldDigest(now, path) && lastRoomViewRead()?.source === 'full';
  if (archive) utimesSync(archive, new Date(billedAt), new Date(billedAt));
  const next = compactResourceLedger(path, { ...policy, minBytes: fixture.min_bytes }, now);
  const retained = !!archive && next.outcome === 'compacted' && existsSync(archive);
  resetRoomViewMemory();
  return { built, hit, tail, gzip, merged, refreshed, monthly, retained };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RES-STATE-QUICK-DB-AND-ROTATE-PROOF',
  title: 'Current world reads resume from disk and preserve racing actor patches across gzip rotation',
  async run(ctx) {
    const proof = proveRotation(ctx.universeRoot);
    ctx.recorder.event('resource-state.rotation', proof);
    return Object.values(proof).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(proof) };
  },
}];

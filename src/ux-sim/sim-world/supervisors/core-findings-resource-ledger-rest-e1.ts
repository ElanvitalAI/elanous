// CORE-FINDINGS-RESOURCE-LEDGER-REST-E1 — the remaining cell is evidence only: preserve the
// compact-world proof and pin the delivered behavior while exercising the real ledger entry point.
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import assert from 'node:assert/strict';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from '../../../resource-ledger/compact.js';
import { activeResourceLeases, latestSlotCapacityPolicy, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { hostObservation, loadHostObservationPolicy, observationsByHost } from '../../../kit/host-liveness/observations.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-E1',
  title: 'Preserve compact-world resource ledger behavior without widening it',
  async run(ctx) {
    const source = readFileSync(compactPolicyPath(), 'utf8');
    const policy = parseCompactPolicy(source);
    const { input_bytes, max_bytes, recent_bytes } = parse(source).proof;
    const path = resourceLedgerPath(ctx.universeRoot);
    mkdirSync(dirname(path), { recursive: true });
    const host = `sim-rest-${ctx.seed}`;
    const now = new Date('2026-12-19T00:00:00Z');
    const old = new Date(now.getTime() - policy.archiveKeepDays * 86_400_000).toISOString();
    const fresh = now.toISOString();
    const by = 'OP';
    const actor = { kind: 'process', id: `process:${host}`, host };
    const gone = `${actor.id}-gone`;
    const fp = `fp_rest_${ctx.seed}`;
    const encode = (rows: readonly unknown[]) => rows.map(row => `${JSON.stringify(row)}\n`).join('');

    // Synthetic input enters the real resource-ledger compactor, with only the filesystem as a fake device.
    writeFileSync(path, encode([
      { event: 'world-actor', by, at: old, actor: { ...actor, mode: 'owner', registered: true, owner: by, meta: { first: true }, heartbeatSource: 'beat' } },
      { event: 'world-actor', by, at: old, actor: { ...actor, id: gone, mode: 'discover' } },
      { event: 'world-sweep', by, at: old, scope: host, ok: true, appeared: [actor.id], gone: [gone], counts: {}, beats: {} },
      { event: 'lease-created', at: old, lease: { id: fp, fp, host, lane: 'ta', resources: { cpu: ctx.seed }, mission: {}, ttlMs: input_bytes, startedAt: old, heartbeatAt: old } },
      { event: 'slot-capacity-policy', writer: 'RES', at: old, policy: { kind: 'host', host, capacity: ctx.seed } },
    ]));
    const history = encode([
      { event: 'world-actor', by, at: old, actor: { ...actor, mode: 'discover', owner: 'other', meta: { second: true } } },
      { event: 'world-sweep', by, at: old, scope: host, ok: true, appeared: [], gone: [], counts: {}, beats: { [actor.id]: old } },
      { event: 'brain-observed', by, at: old, host, provider: by, fact: 'ok' },
      { event: 'host-util-observed', by, at: old, host, slotsUsed: ctx.seed, slotsCap: ctx.seed, pods: ctx.seed },
      hostObservation({ at: old, host, signal: 'ssh', ok: false, source: by }),
      { event: 'res-decision', at: old, row: { source: 'guardian', action: 'check', decision: 'allow', host, rule: by, policyVersion: by } },
    ]);
    const block = history.repeat(Math.ceil(policy.minBytes / Buffer.byteLength(history)));
    let remaining = input_bytes - recent_bytes - statSync(path).size;
    while (remaining > 0) {
      const chunk = remaining >= block.length ? block : history.repeat(Math.ceil(remaining / history.length));
      appendFileSync(path, chunk);
      remaining -= chunk.length;
    }
    const sample = encode([{ event: 'host-util-observed', by, at: fresh, host, slotsUsed: ctx.seed, slotsCap: ctx.seed, pods: ctx.seed }]);
    appendFileSync(path, sample.repeat(Math.ceil(recent_bytes / sample.length)));
    appendFileSync(path, encode([
      { event: 'world-actor', at: fresh, by, actor: { ...actor, mode: 'owner', purpose: host } },
      { event: 'world-sweep', at: fresh, by, scope: host, ok: true, appeared: [], gone: [], counts: {}, beats: {} },
      hostObservation({ at: fresh, host, signal: 'ssh', ok: ctx.seed % 2 === 0, source: by }),
    ]));

    const snapshot = () => {
      const rows = readResourceLedger(path);
      return {
        world: foldWorld(rows, now),
        leases: activeResourceLeases(rows),
        slot: latestSlotCapacityPolicy(rows, 'host', host),
        live: observationsByHost(rows, loadHostObservationPolicy(), now).get(host),
      };
    };
    const before = snapshot();
    const retired = before.world.actors.find(item => item.id === gone);
    before.world.actors = before.world.actors.filter(item => item.id !== gone);
    const report = compactResourceLedger(path, policy, now);
    const after = snapshot();

    // C1: every independent literal that the existing compact-world proof checks remains true.
    assert.equal(report.outcome, 'compacted');
    assert.ok(report.beforeBytes! >= input_bytes);
    assert.ok(report.afterBytes! >= recent_bytes);
    assert.ok(report.afterBytes! <= max_bytes);
    assert.equal(report.retired, 1);
    assert.equal(retired?.state, 'off');
    assert.equal(before.world.actors[0]?.heartbeatAt, old);
    assert.equal(report.checkpoints, 1);
    assert.ok(before.leases.length > 0);
    assert.ok((before.live?.length ?? 0) > 0);
    assert.equal(before.slot?.capacity, ctx.seed);
    assert.equal(before.world.actors[0]?.owner, by);

    // E1: the already delivered world, lease, slot and liveness view is unchanged by adding this cell.
    assert.ok(isDeepStrictEqual(after, before));

    // U1: the synthetic input was accepted at the real compaction entry point, not by copying its result.
    assert.equal(report.outcome, 'compacted');
    assert.ok((report.movedRows ?? 0) > 0);

    ctx.recorder.event('resource-ledger.rest-e1', {
      c1: 'compact-world-literals-preserved',
      e1: 'folded-state-pinned',
      u1: 'real-compaction-entry-point',
      outcome: report.outcome,
      movedRows: report.movedRows,
    });
    return { ok: true };
  },
}];

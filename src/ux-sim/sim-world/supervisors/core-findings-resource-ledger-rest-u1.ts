import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { compactPolicyPath, parseCompactPolicy } from '../../../resource-ledger/compact.js';
import { activeResourceLeases, latestSlotCapacityPolicy, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { hostObservation, loadHostObservationPolicy, observationsByHost } from '../../../kit/host-liveness/observations.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-U1',
  title: 'Archive stale history while retaining world, leases, slot policy and liveness',
  async run(ctx) {
    const source = readFileSync(compactPolicyPath(), 'utf8');
    const policy = parseCompactPolicy(source);
    const { input_bytes, max_bytes, recent_bytes } = parse(source).proof;
    const path = resourceLedgerPath(ctx.universeRoot);
    mkdirSync(dirname(path), { recursive: true });
    const host = `sim-${ctx.seed}`;
    const now = new Date();
    const at = new Date(now.getTime() - policy.archiveKeepDays * 86_400_000).toISOString();
    const by = 'OP';
    const actor = { kind: 'process', id: `process:${host}`, host };
    const gone = actor.id + '-gone';
    const fp = `fp_ledger_${ctx.seed}`;
    const encode = (rows: unknown[]) => rows.map(r => JSON.stringify(r) + '\n').join('');
    writeFileSync(path, encode([
      { event: 'world-actor', by, at, actor: { ...actor, mode: 'owner', registered: true, owner: by, meta: { first: true }, heartbeatSource: 'beat' } },
      { event: 'world-actor', by, at, actor: { ...actor, id: gone, mode: 'discover' } },
      { event: 'world-sweep', by, at, scope: host, ok: true, appeared: [actor.id], gone: [gone], counts: {}, beats: {} },
      { event: 'lease-created', at, lease: { id: fp, fp, host, lane: 'ta', resources: { cpu: ctx.seed }, mission: {}, ttlMs: input_bytes, startedAt: at, heartbeatAt: at } },
      { event: 'slot-capacity-policy', writer: 'RES', at, policy: { kind: 'host', host, capacity: ctx.seed } },
    ]));
    const history = encode([
      { event: 'world-actor', by, at, actor: { ...actor, mode: 'discover', owner: 'other', meta: { second: true } } },
      { event: 'world-sweep', by, at, scope: host, ok: true, appeared: [], gone: [], counts: {}, beats: { [actor.id]: at } },
      { event: 'brain-observed', by, at, host, provider: by, fact: 'ok' },
      { event: 'host-util-observed', by, at, host, slotsUsed: ctx.seed, slotsCap: ctx.seed, pods: ctx.seed },
      hostObservation({ at, host, signal: 'ssh', ok: false, source: by }),
      { event: 'res-decision', at, row: { source: 'guardian', action: 'check', decision: 'allow', host, rule: by, policyVersion: by } },
    ]);
    const block = history.repeat(Math.ceil(policy.minBytes / Buffer.byteLength(history)));
    let remaining = input_bytes - recent_bytes - statSync(path).size;
    while (remaining > 0) {
      const chunk = remaining >= block.length ? block : history.repeat(Math.ceil(remaining / history.length));
      appendFileSync(path, chunk);
      remaining -= chunk.length;
    }
    const fresh = now.toISOString();
    // A retained recent window makes wholesale deletion fail the lower bound as well as the golden checks.
    const sample = encode([{ event: 'host-util-observed', by, at: fresh, host, slotsUsed: ctx.seed, slotsCap: ctx.seed, pods: ctx.seed }]);
    appendFileSync(path, sample.repeat(Math.ceil(recent_bytes / sample.length)));
    appendFileSync(path, encode([
      { event: 'world-actor', at: fresh, by, actor: { ...actor, mode: 'owner', purpose: host } },
      { event: 'world-sweep', at: fresh, by, scope: host, ok: true, appeared: [], gone: [], counts: {}, beats: {} },
      hostObservation({ at: fresh, host, signal: 'ssh', ok: ctx.seed % 2 === 0, source: by }),
    ]));
    const snapshot = () => {
      const rows = readResourceLedger(path);
      return { world: foldWorld(rows, now), leases: activeResourceLeases(rows), slot: latestSlotCapacityPolicy(rows, 'host', host),
        live: observationsByHost(rows, loadHostObservationPolicy(), now).get(host) };
    };
    const before = snapshot();
    const retired = before.world.actors.find(a => a.id === gone);
    before.world.actors = before.world.actors.filter(a => a.id !== gone);
    const child = spawnSync('bun', [resolve(import.meta.dir, '../../../resource-ledger/compact.ts')], {
      env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(ctx.universeRoot, process.env) }, encoding: 'utf8', timeout: 180_000,
    });
    if (child.status !== 0) return { ok: false, reason: 'entry-failed', diff: `${child.status}: ${child.stderr}` };
    let report: any;
    try { report = JSON.parse(child.stdout); } catch { return { ok: false, reason: 'entry-invalid-output', diff: child.stdout }; }
    if (report.outcome !== 'ok' || report.result !== 'compacted') return { ok: false, reason: 'entry-not-compacted', diff: child.stdout };
    if (!(report.beforeBytes! >= 219000000 && report.afterBytes! >= 20000000 && report.afterBytes! <= 40000000)
      || report.retired !== 1 || retired?.state !== 'off' || before.world.actors[0]?.heartbeatAt !== at
      || report.checkpoints !== 1 || !before.leases.length || !before.live?.length || before.slot?.capacity !== ctx.seed
      || before.world.actors[0]?.owner !== by || !isDeepStrictEqual(snapshot(), before)) {
      return { ok: false, reason: 'ledger-compaction', diff: JSON.stringify(report) };
    }
    return { ok: true };
  },
}];

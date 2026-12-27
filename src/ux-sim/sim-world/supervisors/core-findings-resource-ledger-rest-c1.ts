import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from '../../../resource-ledger/compact.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-C1',
  title: 'Preserve the last seen observation through compaction',
  async run(ctx) {
    const path = resourceLedgerPath(ctx.universeRoot);
    mkdirSync(dirname(path), { recursive: true });
    const now = new Date('2027-01-20T00:00:00.000Z');
    const policy = { ...parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8')), minBytes: 0, retireKinds: [] };
    const sweep = (at: string, scope: string, appeared: string[], gone: string[], beats: Record<string, string>, ok = true) =>
      ({ event: 'world-sweep', by: 'sim', at, scope, ok, appeared, gone, beats, counts: {} });
    const rows = [
      { event: 'world-actor', by: 'sim', at: '2026-12-01T00:00:00.000Z', actor: { id: 'A', kind: 'process', mode: 'owner', registered: true, heartbeatSource: 'seen' } },
      { event: 'world-actor', by: 'sim', at: '2026-12-01T00:00:00.000Z', actor: { id: 'B', kind: 'process', mode: 'owner', registered: true, heartbeatSource: 'beat' } },
      sweep('2026-12-02T00:00:00.000Z', 'host-1', ['A', 'B'], [], {}),
      sweep('2026-12-02T12:00:00.000Z', 'host-1', [], [], { B: '2026-12-02T12:00:00.000Z' }),
      sweep('2026-12-03T00:00:00.000Z', 'host-1', [], [], { B: '2026-12-03T00:00:00.000Z' }),
      sweep('2026-12-04T00:00:00.000Z', 'host-1', [], ['A'], {}),
      sweep('2026-12-05T00:00:00.000Z', 'host-1', [], [], { B: '2026-12-05T00:00:00.000Z' }),
    ];
    writeFileSync(path, rows.map(row => JSON.stringify(row) + '\n').join(''));
    const snapshot = () => foldWorld(readResourceLedger(path), now);
    const before = snapshot();
    const a = before.actors.find(actor => actor.id === 'A');
    if (a?.seenAt !== '2026-12-03T00:00:00.000Z' || a.heartbeatAt !== '2026-12-03T00:00:00.000Z' || a.present !== false)
      return { ok: false, reason: 'last-observation-before-compaction', diff: JSON.stringify(a) };
    const report = compactResourceLedger(path, policy, now);
    if (report.outcome !== 'compacted' || !isDeepStrictEqual(snapshot(), before))
      return { ok: false, reason: 'fold-changed-after-compaction', diff: JSON.stringify({ report, before, after: snapshot() }) };
    const again = compactResourceLedger(path, policy, now);
    if (again.outcome === 'error' || !isDeepStrictEqual(snapshot(), before))
      return { ok: false, reason: 'repeat-compaction-changed-fold', diff: JSON.stringify(again) };
    return { ok: true };
  },
}];

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeRead, readLedger, releaseLock, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveSupplyPickable } from '../../../kit/supply-pickable/live.js';
import { simWorldScenarios as supplyScenes } from './supply-kpi-pickable-per-idle.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-56663-PROOF',
  title: 'Corrupt ledger invalidates stale supply without losing the ledger',
  async run(ctx) {
    // Exercise the original scene's measured, unread, first-run and KPI boundaries too.
    const original = await supplyScenes[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'original') });
    if (!original.ok) return original;
    const root = join(ctx.universeRoot, 'corrupt');
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-26T00:00:00Z');
    const deps = { dir, now, runId: 'proof', policy: loadFleetConductorPolicy(), ports: {} } as ConductorDeps;
    const file = join(dir, 'ledger.json');
    try {
      for (const broken of ['{"goals":', 'null', '[]']) {
        writeFileSync(file, broken);
        writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ at: now.toISOString(), capacity: { room: 1 }, candidates: [{ id: 'STALE' }], supply: { at: now.toISOString(), read: true, pickable: 10 } }));
        const out = await nodeRead(deps);
        const saved = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
        const reading = liveSupplyPickable(root, +now, { floor: 1, freshMin: 60 });
        let rejected = false;
        try { readLedger(deps); } catch { rejected = true; }
        if (out.outcome !== 'error' || out.why !== 'ledger-unreadable' || readFileSync(file, 'utf8') !== broken || !rejected || saved.candidates.length !== 0 || saved.supply.read !== false || saved.supply.pickable !== null || reading.pickablePerIdle !== null || reading.why !== 'fleet conductor ledger unreadable')
          return { ok: false, reason: 'Corrupt ledger did not invalidate supply safely', diff: JSON.stringify({ broken, out, saved, reading, rejected }) };
      }
      ctx.recorder.event('corrupt-ledger-supply', { cases: 3, unread: true, ledgerPreserved: true });
      return { ok: true };
    } finally { releaseLock(deps); }
  },
}];

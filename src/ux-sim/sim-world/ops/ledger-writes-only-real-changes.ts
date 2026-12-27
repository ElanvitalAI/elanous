import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { readResourceLedger, recordHostReadinessHeartbeat } from '../../../resource-ledger/resource-ledger.js';
import { heartbeatDiagnostics } from '../../../resource-ledger/host-readiness.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as heldScenarios } from './ledger-held-measurements.js';
export { runHeldRowsHour } from './ledger-held-measurements.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-WRITES-ONLY-REAL-CHANGES',
  title: 'Late readiness observations do not overwrite a newer host state',
  async run(ctx) {
    const heldResult = await heldScenarios[0]!.run(ctx);
    if (!heldResult.ok) return heldResult;
    const path = join(ctx.universeRoot, 'readiness-ledger.jsonl');
    rmSync(path, { force: true });
    const h = { host: 'sim-a', at: '2026-12-10T00:01:00.000Z', sshAvailable: true, maintenance: true,
      gateProtected: false, tools: { bun: true } };
    recordHostReadinessHeartbeat(h, path);
    recordHostReadinessHeartbeat({ tools: { bun: true }, gateProtected: false, maintenance: true, sshAvailable: true, at: h.at, host: h.host }, path);
    if (readResourceLedger(path).length !== 1) return { ok: false, diff: 'same heartbeat with reordered fields must not append' };
    recordHostReadinessHeartbeat({ ...h, at: '2026-12-10T00:00:00.000Z', maintenance: false }, path);
    const events = readResourceLedger(path);
    if (events.length !== 1) return { ok: false, diff: `late observation must not append; got ${events.length} rows` };
    if (heartbeatDiagnostics(events, new Date('2026-12-10T00:01:01.000Z'))[0]?.reason !== 'maintenance')
      return { ok: false, diff: 'newer maintenance state must remain visible' };
    recordHostReadinessHeartbeat({ ...h, tools: { bun: false } }, path);
    if (readResourceLedger(path).length !== 2) return { ok: false, diff: 'same-time changed check must append immediately' };
    return { ok: true };
  },
}];

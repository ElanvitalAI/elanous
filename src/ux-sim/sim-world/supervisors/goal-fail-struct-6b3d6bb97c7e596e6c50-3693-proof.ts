// Partial evidence: a closed PR no longer has an actionable pregate-red incident.
// This does not demonstrate repair of an open PR or prove the historical cause.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, tick, type IncidentIo } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-6B3D6BB97C7E596E6C50-3693-PROOF',
  title: 'A closed PR pregate incident resolves before its deadline',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'pregate-3693-'));
    try {
      const { policy, error } = loadIncidentPolicy();
      if (!policy) throw Error(`incident policy: ${error}`);
      const io: IncidentIo = { stateRoot: root, policy, notify: () => {}, facts: {
        hostGone: () => null, kpiOk: () => null, readbackMet: () => null,
        prClosed: pr => pr === 600 ? true : pr === 601 ? false : null,
      } };
      const start = Date.UTC(2026, 11, 30, 6, 24);
      for (const n of [600, 601, 602]) {
        const r = raise(io, { key: `pr-${n}-pregate-red`, owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'pregate RED', by: 'LAND-GRAPH' }, new Date(start));
        if (r.outcome !== 'opened') return { ok: false, reason: 'incident not opened', diff: JSON.stringify(r) };
      }
      const result = tick(io, new Date(start + 5 * 60_000));
      const states = Object.fromEntries(readIncidents(io).map(i => [i.key, i.state]));
      ctx.recorder.event('pregate-incident', { autoResolved: result.autoResolved, states });
      if (JSON.stringify(result.autoResolved ?? []) !== JSON.stringify(['pr-600-pregate-red']) ||
          states['pr-600-pregate-red'] !== 'resolved' || states['pr-601-pregate-red'] !== 'detected' || states['pr-602-pregate-red'] !== 'detected') {
        return { ok: false, reason: 'closed PR pregate incident did not resolve before deadline, or an open/unknown PR resolved', diff: JSON.stringify({ autoResolved: result.autoResolved ?? [], states }) };
      }
      const again = tick(io, new Date(start + 6 * 60_000));
      if ((again.autoResolved ?? []).length !== 0) return { ok: false, reason: 'repeat tick resolved the same incident twice', diff: JSON.stringify(again.autoResolved) };
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

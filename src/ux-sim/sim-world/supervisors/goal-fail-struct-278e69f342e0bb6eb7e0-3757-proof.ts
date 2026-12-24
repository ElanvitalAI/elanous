// GOAL-FAIL-STRUCT-278E69F342E0BB6EB7E0-3757-PROOF — cell FAIL-STRUCT-278E69F342E0BB6EB7E0-3757 (x3 «TRAIN-MANAGER does
// not close «pr-merge-conflict» in time»). land-graph raises `pr-<n>-merge-conflict` (TRAIN-MANAGER lane) but the shipped
// auto_resolve policy had no rule that closed it: the PR merged and the incident stayed open forever, so every COS
// owner-sla tick re-minted the same failure signature. The repair is one shipped-policy rule (pr-merge-conflict-closed,
// the existing pr-closed reader): the moment the PR leaves the fresh open-PR list the sweep resolves the incident
// BEFORE the tick climbs — the card's cause is gone, so the signature cannot re-mint. An open PR or an unreadable
// fact keeps the incident open and climbing (the failure path for a genuinely unresolved conflict is NOT weakened).
// E1 (in the .sim test, against a patched COPY of policy.yaml — data, not code): with the rule removed, the
// pre-repair policy, the same incident stays open and climbs again.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, tick, type AutoResolveFacts, type IncidentIo } from '../../../kit/incident/index.js';
import type { SimWorldScenario } from '../types.js';

export const NOW = Date.UTC(2026, 11, 24, 12, 0, 0);
const at = (m: number) => new Date(NOW + m * 60_000);

/** The pr-closed facts the sweep reads (the live reader checks a fresh open-PR snapshot):
 *  600 merged → gone · 601 still open → false · 602 unknown → null (never resolves on an unreadable fact). */
const facts: AutoResolveFacts = {
  hostGone: () => null,
  kpiOk: () => null,
  readbackMet: () => null,
  prClosed: pr => (pr === 600 ? true : pr === 601 ? false : null),
};

function io(stateRoot: string): IncidentIo {
  const { policy, error } = loadIncidentPolicy();
  if (!policy) throw Error(`shipped incident policy unreadable: ${error}`);
  return { stateRoot, policy, notify: () => {}, facts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-278E69F342E0BB6EB7E0-3757-PROOF',
  title: 'A merged PR ends its merge-conflict incident on the sweep before the tick climbs; an open or unknown PR still climbs',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'incident-3757-'));
    try {
      const w = io(join(dir, 'state'));
      for (const key of ['pr-600-merge-conflict', 'pr-601-merge-conflict', 'pr-602-merge-conflict']) {
        const r = raise(w, { key, owner: 'TRAIN-MANAGER', severity: 'P1', detail: 'land refusal: merge-conflict', by: 'LAND-GRAPH' }, at(0));
        if (r.outcome !== 'opened') return { ok: false, reason: `raise ${key} → ${r.outcome} (${r.error ?? ''})`, diff: JSON.stringify(r) };
      }
      // The P1 clock (60 min) has expired — the tick sweeps BEFORE it climbs: 600 closes, 601/602 climb.
      const t = tick(w, at(61));
      const moved = [...t.climbed, ...t.carded, ...t.deferred].map(k => k.split('→')[0]!);
      const states = Object.fromEntries(readIncidents(w).map(i => [i.key, i.state]));
      const closed = readIncidents(w).find(i => i.key === 'pr-600-merge-conflict')!;
      ctx.recorder.event('incident-3757.tick', { autoResolved: t.autoResolved, moved, states });
      const ok = JSON.stringify(t.autoResolved) === JSON.stringify(['pr-600-merge-conflict'])
        && !moved.includes('pr-600-merge-conflict') && moved.includes('pr-601-merge-conflict') && moved.includes('pr-602-merge-conflict')
        && states['pr-600-merge-conflict'] === 'resolved' && states['pr-601-merge-conflict'] !== 'resolved' && states['pr-602-merge-conflict'] !== 'resolved'
        && closed.history.at(-1)!.by === 'incident:auto-resolve';
      if (!ok) return { ok: false, reason: 'C1 the pr-closed sweep did not end the merged PR merge-conflict incident before the climb', diff: JSON.stringify({ autoResolved: t.autoResolved, moved, states }) };
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];

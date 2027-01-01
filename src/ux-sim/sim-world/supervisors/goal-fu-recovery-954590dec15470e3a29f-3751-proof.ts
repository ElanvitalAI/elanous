// GOAL-FU-RECOVERY-954590DEC15470E3A29F-3751-PROOF — A closed PR baseline-failing-focused incident resolves before its deadline.
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, raise, readIncidents, tick, type IncidentIo } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const NOW = Date.UTC(2026, 11, 31, 13, 46, 9);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-954590DEC15470E3A29F-3751-PROOF',
    title: 'A closed PR baseline-failing-focused incident resolves before its deadline',
    async run(ctx) {
      const root = mkdtempSync(join(ctx.universeRoot, 'baseline-focused-3751-'));
      try {
        const { policy, error } = loadIncidentPolicy();
        if (!policy) throw Error(`incident policy: ${error}`);
        const io: IncidentIo = {
          stateRoot: root,
          policy,
          notify: () => {},
          facts: {
            hostGone: () => null,
            kpiOk: () => null,
            readbackMet: () => null,
            prClosed: (pr) => (pr === 60185 ? true : pr === 60186 ? false : null),
          },
        };
        for (const n of [60185, 60186, 60187]) {
          const r = raise(
            io,
            {
              key: `pr-${n}-baseline-failing-focused`,
              owner: 'TRAIN-MANAGER',
              severity: 'P1',
              detail: 'focused tests fail',
              by: 'LAND-GRAPH',
            },
            new Date(NOW),
          );
          if (r.outcome !== 'opened') {
            return simWorldFailure('incident not opened', JSON.stringify(r));
          }
        }
        const result = tick(io, new Date(NOW + 61 * 60_000));
        const moved = [...result.climbed, ...result.carded, ...result.deferred].map((k) => k.split('→')[0]!);
        const incidents = readIncidents(io);
        const states = Object.fromEntries(incidents.map((i) => [i.key, i.state]));
        const closed = incidents.find((i) => i.key === 'pr-60185-baseline-failing-focused');
        ctx.recorder.event('baseline-failing-focused-incident', {
          autoResolved: result.autoResolved ?? [],
          moved,
          states,
        });
        const ok =
          JSON.stringify(result.autoResolved ?? []) === JSON.stringify(['pr-60185-baseline-failing-focused']) &&
          !moved.includes('pr-60185-baseline-failing-focused') &&
          moved.includes('pr-60186-baseline-failing-focused') &&
          moved.includes('pr-60187-baseline-failing-focused') &&
          states['pr-60185-baseline-failing-focused'] === 'resolved' &&
          states['pr-60186-baseline-failing-focused'] === 'detected' &&
          states['pr-60187-baseline-failing-focused'] === 'detected' &&
          closed?.history.at(-1)?.by === 'incident:auto-resolve';
        if (!ok) {
          return simWorldFailure(
            'closed PR baseline-failing-focused incident did not resolve before deadline, or an open/unknown PR resolved',
            JSON.stringify({ autoResolved: result.autoResolved ?? [], moved, states }),
          );
        }
        const again = tick(io, new Date(NOW + 62 * 60_000));
        if ((again.autoResolved ?? []).length !== 0) {
          return simWorldFailure('repeat tick resolved the same incident twice', JSON.stringify(again.autoResolved));
        }
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];

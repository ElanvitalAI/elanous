// READBACK-REPEAT-FOLD — SimKit proof for READBACK-BUSY-HAND-FALSE-INCIDENT-2:
// Drives REAL `kit/incident` (`loadIncidentPolicy`, `readIncidents`) + `recordReadbackFailuresConcurrent`:
//   1) 9 repeated & concurrent readback watches on the same target fold into 1 incident (`count === 9`, 0 duplicate alerts)
//   2) Distinct targets / different actions open separate incidents cleanly (E1 baseline preservation)
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import {
  recordReadbackFailuresConcurrent,
  type ReadbackFailureEvent,
} from '../../../nexus/api/readback-incident-fold.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function runSeed(root: string, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  mkdirSync(root, { recursive: true });
  const loaded = loadIncidentPolicy();
  if (!loaded.policy) return fail('incident policy missing', String(loaded.error));
  const io: IncidentIo = { stateRoot: root, policy: loaded.policy };
  const t0 = new Date(Date.parse('2026-12-09T06:00:00Z') + seed * 60_000);
  const target = `HAND-${90 + seed}`;

  const nineSameTarget: ReadbackFailureEvent[] = Array.from({ length: 9 }, (_, i) => ({
    action: 'mail-seen',
    target: i % 2 === 0 ? target : target.toLowerCase(),
    owner: 'SILENCE-WATCH',
    by: `DET-${(i % 3) + 1}`,
    detail: `concurrent watch #${i + 1}`,
    ref: `mail:${seed}${String(i).padStart(2, '0')}`,
  }));

  const res = await recordReadbackFailuresConcurrent(io, nineSameTarget, t0);
  const incidents = readIncidents(io);
  if (incidents.length !== 1 || res.incidentsCreated !== 1 || incidents[0]?.meta.count !== 9) {
    return fail('9 concurrent same-target watches did not fold to 1 incident', JSON.stringify({ res, incidents }));
  }

  // Distinct target (E1): remains an independent 2nd incident
  const distinct = await recordReadbackFailuresConcurrent(
    io,
    [{ action: 'mail-seen', target: `HAND-${80 + seed}`, owner: 'SILENCE-WATCH', by: 'DET-1', detail: 'other target', ref: `mail:${seed}99` }],
    t0,
  );
  if (distinct.openedCount !== 1 || readIncidents(io).length !== 2) {
    return fail('distinct target incident was erroneously folded', JSON.stringify({ distinct, incidents: readIncidents(io) }));
  }

  return {
    seed,
    foldedIncidentCount: 1,
    foldedMetaCount: incidents[0]!.meta.count,
    distinctTotalIncidents: readIncidents(io).length,
  };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Record<string, unknown>[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const dir = join(ctx.universeRoot, `s${seed}`);
    rmSync(dir, { recursive: true, force: true });
    const out = await runSeed(dir, seed);
    if ('ok' in out && out.ok === false) return out as SimWorldScenarioOutcome;
    rows.push(out as Record<string, unknown>);
  }
  ctx.recorder.event('readback-repeat-fold', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'READBACK-REPEAT-FOLD',
    title: 'Repeated and concurrent readback watches on one target fold into a single incident',
    run,
  },
];

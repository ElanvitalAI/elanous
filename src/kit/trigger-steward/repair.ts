// Observation: current drift SHA + prescription. Decision: bounded, same-owner live declaration.
// Recovery: the existing registry update door; refusals stay with the prescription's existing owner.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { debug } from '../../debug/log.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, triggerRegistryPath } from '../../loops/trigger-registry.js';
import type { DriftRow, Prescription } from './index.js';

export interface DriftTreatment {
  readonly graphId: string;
  readonly to: string;
  readonly outcome: 'updated' | 'unchanged' | 'handoff';
  readonly why: string;
}

export function repairDeclarationDrift(o: {
  stateRoot: string; packageRoot: string; now: Date; drift: readonly DriftRow[];
  prescriptions: readonly Prescription[]; limit: number;
}): DriftTreatment[] {
  const candidates = o.prescriptions.filter(p => p.kind === 'reregister')
    .flatMap(p => p.graphIds.map(graphId => ({ graphId, to: p.to })));
  if (!candidates.length || o.limit <= 0 || !existsSync(triggerRegistryPath(o.stateRoot))) return [];
  const db = openTriggerRegistry(o.stateRoot);
  const out: DriftTreatment[] = [];
  try {
    for (const { graphId, to } of candidates.slice(0, o.limit)) {
      let result: DriftTreatment;
      try {
        const drift = o.drift.find(d => d.graphId === graphId);
        const row = listTriggers(db).find(r => r.graphId === graphId);
        if (!drift || !row || row.stage !== 'live' || row.declSha !== drift.registrySha)
          throw new Error('Observed registry version is no longer live/current');
        if (resolve(o.packageRoot, row.file) !== resolve(o.packageRoot, drift.file))
          throw new Error('Drift path differs from the registered declaration');
        const decl = readTriggerDecl(row.file, o.packageRoot);
        if (decl.graphId !== graphId || decl.owner !== row.owner || decl.absorbs?.length)
          throw new Error('Identity, ownership or retirement change requires the existing owner');
        const update = registerTrigger(db, decl, { update: true, now: o.now, packageRoot: o.packageRoot, expectedLiveSha: row.declSha });
        result = { graphId, to, outcome: update.updated ? 'updated' : 'unchanged', why: 'Declaration revalidated through the registry update door' };
      } catch (e) {
        result = { graphId, to, outcome: 'handoff', why: e instanceof Error ? e.message : String(e) };
      }
      debug.log('trigger-steward', 'drift-treatment', result);
      out.push(result);
    }
  } finally { db.close(); }
  return out;
}

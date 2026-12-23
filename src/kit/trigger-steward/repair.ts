// Observation: current drift SHA + prescription. Decision: bounded, same-owner live declaration.
// Recovery: registry transaction stores the update receipt before the JSONL projection.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { debug } from '../../debug/log.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, triggerRegistryPath } from '../../loops/trigger-registry.js';
import type { DriftRow, Prescription } from './index.js';

export interface DriftTreatment {
  readonly graphId: string;
  readonly to: string;
  readonly outcome: 'updated' | 'unchanged' | 'handoff';
  readonly why: string;
}

/** Project committed receipts idempotently; a failed read or append must stop the cycle. */
export function recoverDriftTreatments(stateRoot: string, home: string): void {
  if (!existsSync(triggerRegistryPath(stateRoot))) return;
  const db = openTriggerRegistry(stateRoot);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS trigger_steward_treatments (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, body TEXT NOT NULL)`);
    const path = join(home, 'treatments.jsonl');
    const seen = new Set<number>();
    if (existsSync(path)) for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
      const row = JSON.parse(line) as { receiptId?: number };
      if (row.receiptId !== undefined) seen.add(row.receiptId);
    }
    const rows = db.query<{ id: number; at: string; body: string }, []>('SELECT id, at, body FROM trigger_steward_treatments ORDER BY id').all();
    for (const row of rows) if (!seen.has(row.id))
      appendFileSync(path, JSON.stringify({ at: row.at, receiptId: row.id, ...JSON.parse(row.body) }) + '\n');
  } finally { db.close(); }
}

export function repairDeclarationDrift(o: {
  stateRoot: string; packageRoot: string; now: Date; drift: readonly DriftRow[];
  prescriptions: readonly Prescription[]; limit: number; reopenAfterMin?: number;
}): DriftTreatment[] {
  const candidates = o.prescriptions.filter(p => p.kind === 'reregister')
    .flatMap(p => p.graphIds.map(graphId => ({ graphId, to: p.to })));
  if (!candidates.length || o.limit <= 0 || !existsSync(triggerRegistryPath(o.stateRoot))) return [];
  const db = openTriggerRegistry(o.stateRoot);
  const out: DriftTreatment[] = [];
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS trigger_steward_treatments (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, body TEXT NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS trigger_steward_refusals (graph_id TEXT NOT NULL, sha TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (graph_id, sha))`);
    let updates = 0;
    for (const { graphId, to } of candidates) {
      if (updates >= Math.min(1, o.limit)) break;
      const observedSha = o.drift.find(d => d.graphId === graphId)?.registrySha ?? '';
      const refusal = db.query<{ at: string }, [string, string]>('SELECT at FROM trigger_steward_refusals WHERE graph_id = ? AND sha = ?').get(graphId, observedSha);
      if (refusal && Date.parse(refusal.at) > o.now.getTime() - (o.reopenAfterMin ?? 360) * 60_000) continue;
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
        const update = registerTrigger(db, decl, { update: true, now: o.now, packageRoot: o.packageRoot,
          expectedLiveSha: row.declSha, expectedOwner: row.owner, onRegistered: updated => {
            const receipt: DriftTreatment = { graphId, to, outcome: updated ? 'updated' : 'unchanged', why: 'Declaration revalidated through the registry update door' };
            db.query('INSERT INTO trigger_steward_treatments (at, body) VALUES (?, ?)').run(o.now.toISOString(), JSON.stringify(receipt));
          } });
        result = { graphId, to, outcome: update.updated ? 'updated' : 'unchanged', why: 'Declaration revalidated through the registry update door' };
        if (update.updated) updates++;
      } catch (e) {
        if (e instanceof Error && e.name === 'SQLiteError') throw e;
        result = { graphId, to, outcome: 'handoff', why: e instanceof Error ? e.message : String(e) };
        db.transaction(() => {
          db.query('INSERT INTO trigger_steward_treatments (at, body) VALUES (?, ?)').run(o.now.toISOString(), JSON.stringify(result));
          db.query('INSERT OR REPLACE INTO trigger_steward_refusals (graph_id, sha, at) VALUES (?, ?, ?)').run(graphId, observedSha, o.now.toISOString());
        }).immediate();
      }
      debug.log('trigger-steward', 'drift-treatment', result);
      out.push(result);
    }
  } finally { db.close(); }
  return out;
}

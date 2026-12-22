import type { Database } from 'bun:sqlite';
import type { Assignment } from './spot-run.js';
import type { WorkerHooks } from './spot-fleet.js';

/** Binding owned by FLEET-SUBAGENT-CAPSULE-PATH. No binding means no advertised capacity.
 * Placement remains fleet-pool's responsibility; this port only executes an assigned capsule.
 * The result uses the existing fleet receipt/artifact contract for HQ harvest.
 */
export interface SpotSubagentPort {
  ready(): boolean;
  run(job: Assignment, signal: AbortSignal, hooks: WorkerHooks): Promise<object>;
}
export type SubagentCapacity = { slots: number; reason: 'ready' | 'busy' | 'draining' | 'missing-deps' };
export function subagentCapacity(port: SpotSubagentPort | undefined, busy: boolean, draining: boolean): SubagentCapacity {
  if (draining) return { slots: 0, reason: 'draining' };
  if (busy) return { slots: 0, reason: 'busy' };
  try { if (port?.ready()) return { slots: 1, reason: 'ready' }; } catch { /* unavailable dependency */ }
  return { slots: 0, reason: 'missing-deps' };
}
function table(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS spot_subagent_capacity (
    instance TEXT PRIMARY KEY REFERENCES expected_cells(instance) ON DELETE CASCADE, capacity TEXT NOT NULL)`);
}
export function reportSubagentCapacity(db: Database, instance: string, value: unknown, draining: boolean) {
  table(db);
  const v = value as Partial<SubagentCapacity> | undefined;
  // The existing pull loop is serial: advertise at most its one execution slot.
  const capacity: SubagentCapacity = draining ? { slots: 0, reason: 'draining' }
    : v?.reason === 'ready' && Number.isSafeInteger(v.slots) && v.slots! > 0 ? { slots: 1, reason: 'ready' }
    : { slots: 0, reason: v?.reason === 'busy' ? 'busy' : 'missing-deps' };
  db.run('INSERT OR REPLACE INTO spot_subagent_capacity VALUES(?,?)', [instance, JSON.stringify(capacity)]);
}
export function readSubagentCapacity(db: Database, instance: string): SubagentCapacity {
  table(db);
  const row = db.query<{ capacity: string }, [string]>('SELECT capacity FROM spot_subagent_capacity WHERE instance=?').get(instance);
  return row ? JSON.parse(row.capacity) : { slots: 0, reason: 'missing-deps' };
}

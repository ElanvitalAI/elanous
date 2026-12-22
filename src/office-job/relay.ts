import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export interface Handoff {
  id: string; source: string; target: string; artifact: string; sha256: string; unit: string;
}
export type HandoffState = 'queued' | 'receiving' | 'parked' | 'starting' | 'started' | 'hash-mismatch' | 'expired' | 'needs-human';
export interface HandoffRow extends Handoff { state: HandoffState; expires: number }
export interface RelayPolicy { parkTtlMs: number; maxArtifactBytes: number }
export function loadRelayPolicy(): RelayPolicy {
  const p = parse(readFileSync(new URL('../../graphs/policies/office-relay.yaml', import.meta.url), 'utf8'));
  const clamp = (v: unknown, min: number, max: number) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Invalid office relay policy');
    return Math.trunc(Math.max(min, Math.min(max, v)));
  };
  return { parkTtlMs: clamp(p.park_ttl_ms, 1000, 86400000), maxArtifactBytes: clamp(p.max_artifact_bytes, 1, 67108864) };
}
/** W77 port: run on the receiving worker, resolving authorized grant/share handles in user/org scope.
 * receive must enforce maxBytes while streaming and return offline only when no artifact was delivered.
 * startUnit consumes these exact bytes (no refetch/path lookup), applies supervisor/stop-latch checks,
 * and treats UAC/secure desktop as needs-human. No command, credential or URL crosses this interface.
 */
export interface OfficeRelayPort {
  receive(job: Readonly<Handoff>, maxBytes: number): Promise<{ kind: 'offline' } | { kind: 'artifact'; bytes: Uint8Array }>;
  startUnit(job: Readonly<Handoff>, verifiedBytes: Uint8Array): Promise<'started' | 'needs-human'>;
}
export function handoffCard(row: HandoffRow) {
  return { id: row.id, state: row.state, expires: row.expires,
    color: row.state === 'started' ? 'green' : ['hash-mismatch', 'expired', 'needs-human'].includes(row.state) ? 'red' : 'amber' };
}
/** Office job entry for OFFICE-FANOUT-JOB. The caller supplies its user/org-scoped DB.
 * Rows are the durable observation/card source. A parked job can retry until its original TTL.
 * receiving/starting after a process crash requires reconciliation; never blindly repeat a side effect.
 */
export function createOfficeRelayJobEntry(db: Database, port: OfficeRelayPort, now = Date.now) {
  const policy = loadRelayPolicy();
  db.exec(`CREATE TABLE IF NOT EXISTS office_relay_handoffs (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, target TEXT NOT NULL, artifact TEXT NOT NULL,
    sha256 TEXT NOT NULL, unit TEXT NOT NULL, state TEXT NOT NULL, expires INTEGER NOT NULL)`);
  const row = (id: string) => db.query<HandoffRow, [string]>('SELECT * FROM office_relay_handoffs WHERE id = ?').get(id);
  const set = (id: string, state: HandoffState) => {
    db.query('UPDATE office_relay_handoffs SET state = ? WHERE id = ?').run(state, id);
    return row(id)!;
  };
  return {
    row,
    enqueue(job: Handoff): HandoffRow {
      if (![job.id, job.source, job.target, job.artifact, job.unit].every(v => /^[A-Za-z0-9_-]{1,128}$/.test(v))
        || !/^[a-f0-9]{64}$/.test(job.sha256) || job.source === job.target) throw new Error('Invalid handoff');
      const existing = row(job.id);
      if (existing) {
        if (Object.keys(job).some(k => existing[k as keyof Handoff] !== job[k as keyof Handoff])) throw new Error('Handoff identity conflict');
        return existing;
      }
      db.query('INSERT INTO office_relay_handoffs VALUES (?,?,?,?,?,?,?,?)')
        .run(job.id, job.source, job.target, job.artifact, job.sha256, job.unit, 'queued', now() + policy.parkTtlMs);
      return row(job.id)!;
    },
    async run(id: string): Promise<HandoffRow> {
      const job = row(id);
      if (!job) throw new Error('Unknown handoff');
      if (!['queued', 'parked'].includes(job.state)) return job;
      // SQLite CAS also fences concurrent entry instances sharing this scoped ledger.
      const claim = db.query("UPDATE office_relay_handoffs SET state = 'receiving' WHERE id = ? AND state IN ('queued','parked')").run(id);
      if (!claim.changes) return row(id)!;
      if (now() >= job.expires) return set(id, 'expired');
      try {
        const received = await port.receive(Object.freeze({ ...job }), policy.maxArtifactBytes);
        if (now() >= job.expires) return set(id, 'expired');
        if (received.kind === 'offline') return set(id, 'parked');
        // Own a snapshot: a mutable transport buffer cannot change between verification and consumption.
        if (!received.bytes.byteLength || received.bytes.byteLength > policy.maxArtifactBytes) return set(id, 'needs-human');
        const bytes = Uint8Array.from(received.bytes);
        if (createHash('sha256').update(bytes).digest('hex') !== job.sha256) return set(id, 'hash-mismatch');
        set(id, 'starting');
        return set(id, await port.startUnit(Object.freeze({ ...job }), bytes));
      } catch {
        // Transport/dispatch uncertainty is not an offline receipt; no automatic duplicate start.
        return set(id, 'needs-human');
      }
    },
  };
}

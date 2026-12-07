// Explicit, read-only view of a simulation database. This never constructs the
// simulation writer, invokes patrol, or connects to any VM provider.
import { Database } from 'bun:sqlite';
import { boardLine, type State } from './vm-pressure-simulation.js';

export function simulatedPressureBoard(path: string): string {
  try {
    const db = new Database(path, { readonly: true, create: false });
    try {
      const row = db.query('SELECT state FROM simulation WHERE id=1').get() as { state: string } | null;
      if (!row) return '⑦ SIMULATION ONLY · no simulation data';
      const state: unknown = JSON.parse(row.state);
      if (!state || typeof state !== 'object') throw new Error('invalid state');
      const s = state as State;
      const safeText = (v: unknown): v is string => typeof v === 'string' && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/u.test(v);
      const host = (v: unknown) => typeof v === 'string' && /^[a-z0-9][a-z0-9_.-]*$/iu.test(v);
      if (!Array.isArray(s.ledger) || (s.handoff !== undefined && !safeText(s.handoff))) throw new Error('invalid state');
      for (const entry of s.ledger) {
        if (!entry || !host(entry.host) || !['start', 'stop'].includes(entry.action) || !safeText(entry.reason) || !Number.isFinite(entry.costUsd) || entry.costUsd < 0 || !Number.isFinite(entry.at)) throw new Error('invalid ledger');
      }
      if (s.running && (!host(s.running.host) || !safeText(s.running.reason) || !Number.isFinite(s.running.hourlyUsd) || s.running.hourlyUsd < 0 || !Number.isFinite(s.running.startedAt))) throw new Error('invalid running state');
      return `SIMULATION ONLY · ${boardLine(s)}`;
    } finally { db.close(); }
  } catch {
    return '⑦ SIMULATION ONLY · simulation data unavailable or invalid';
  }
}

// Isolated simulation only: stores decisions, never invokes a VM provider or scheduler.
import { Database } from 'bun:sqlite';
import { boardLine, emptyState, tick, type Input, type State } from './vm-pressure-simulation.js';

export interface CostEvidence {
  approval?: { id: string; dayUtc: string; capUsd: number };
  spend?: { source: string; dayUtc: string; asOfMs: number; totalUsd: number; includesStoppedVms?: boolean };
}
export type ObservedInput = Omit<Input, 'approvedDailyCapUsd' | 'spentTodayUsd'> & { spendMaxAgeMs: number };

/** A default policy value or a running-VM-only estimate is not evidence. Caller must supply a
 * trustworthy complete billing total, including stopped resources, from its authoritative source.
 * This adapter cannot verify the source: it is not a production authorization boundary. */
export function evidenceInput(input: ObservedInput, evidence: CostEvidence): Input {
  if (!Number.isFinite(input.nowMs) || !Number.isFinite(new Date(input.nowMs).getTime())) throw new Error('invalid clock');
  const day = new Date(input.nowMs).toISOString().slice(0, 10);
  const a = evidence.approval, s = evidence.spend;
  const approved = a && typeof a.id === 'string' && a.id.trim() && a.dayUtc === day && Number.isFinite(a.capUsd) && a.capUsd > 0;
  const validAge = Number.isFinite(input.spendMaxAgeMs) && input.spendMaxAgeMs >= 0;
  const fresh = s && validAge && s.includesStoppedVms === true && typeof s.source === 'string' && s.source.trim() && s.dayUtc === day && Number.isFinite(s.asOfMs) && s.asOfMs <= input.nowMs && input.nowMs - s.asOfMs <= input.spendMaxAgeMs && Number.isFinite(s.totalUsd) && s.totalUsd >= 0;
  return { ...input, approvedDailyCapUsd: approved ? a.capUsd : undefined, spentTodayUsd: fresh ? s.totalUsd : NaN };
}

/** SQLite serializes simultaneous simulations, committing state and ledger together. A corrupt
 * or unavailable database throws; never reset state on read failure. Not an actuator/outbox. */
export class DurablePressureSimulation {
  private db: Database;
  constructor(path: string) {
    this.db = new Database(path, { create: true });
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS simulation (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL, last_ms REAL NOT NULL); CREATE TABLE IF NOT EXISTS simulation_budget (day TEXT PRIMARY KEY, spend_cents INTEGER NOT NULL, reserved_cents INTEGER NOT NULL)');
  }
  poll(input: ObservedInput, evidence: CostEvidence): State {
    const normalized = evidenceInput(input, evidence);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.query('SELECT state, last_ms FROM simulation WHERE id=1').get() as {state: string; last_ms: number} | null;
      if (row && (!Number.isFinite(row.last_ms) || input.nowMs < row.last_ms)) throw new Error('clock moved backwards');
      const previous = row ? JSON.parse(row.state) as State : emptyState();
      if (!previous || !Array.isArray(previous.ledger) || (previous.running && (typeof previous.running.host !== 'string' || !Number.isFinite(previous.running.startedAt) || !Number.isFinite(previous.running.hourlyUsd)))) throw new Error('invalid simulation state');
      // Cents round in the safe direction. Reservations are deliberately never released within
      // a day, and are added to the billing high-water mark even if billing includes them:
      // conservative double counting is safer than assuming an unverifiable reconciliation.
      const day = new Date(input.nowMs).toISOString().slice(0, 10);
      const budget = this.db.query('SELECT spend_cents, reserved_cents FROM simulation_budget WHERE day=?').get(day) as { spend_cents: number; reserved_cents: number } | null;
      if (budget && (!Number.isSafeInteger(budget.spend_cents) || budget.spend_cents < 0 || !Number.isSafeInteger(budget.reserved_cents) || budget.reserved_cents < 0)) throw new Error('invalid simulation budget');
      // A pre-budget database cannot prove historical reservations; do not silently migrate it.
      if (row && previous.ledger.some(x => x.action === 'start') && !this.db.query('SELECT 1 FROM simulation_budget LIMIT 1').get()) throw new Error('legacy simulation has no budget reservations');
      const cents = (value: number, round: (n: number) => number): number => {
        const result = round(value * 100);
        return Number.isSafeInteger(result) && result >= 0 ? result : NaN;
      };
      const observedSpend = cents(normalized.spentTodayUsd, Math.ceil);
      const highWater = Number.isSafeInteger(observedSpend) ? Math.max(budget?.spend_cents ?? 0, observedSpend) : NaN;
      let reserved = budget?.reserved_cents ?? 0;
      // Carry an ongoing simulated run into the next UTC day, even when billing is absent.
      if (previous.running && row && new Date(row.last_ms).toISOString().slice(0, 10) !== day) {
        const carry = cents(previous.running.hourlyUsd, Math.ceil) * 2;
        reserved += carry;
        if (!Number.isSafeInteger(carry) || !Number.isSafeInteger(reserved)) throw new Error('invalid simulation reservation');
      }
      const cap = cents(normalized.approvedDailyCapUsd ?? NaN, Math.floor);
      const total = highWater + reserved;
      const bounded = Number.isSafeInteger(total) && Number.isSafeInteger(cap);
      const next = tick(previous, { ...normalized, approvedDailyCapUsd: bounded ? cap / 100 : undefined, spentTodayUsd: bounded ? total / 100 : NaN });
      let newReserved = reserved;
      if (!previous.running && next.running) {
        const rate = cents(next.running.hourlyUsd, Math.ceil);
        const amount = rate * 2;
        newReserved += amount;
        if (!Number.isSafeInteger(amount) || !Number.isSafeInteger(newReserved) || !Number.isSafeInteger(highWater + newReserved) || highWater + newReserved > cap) {
          // tick uses raw dollar rates; cent rounding may make its decision too optimistic.
          newReserved = reserved;
          const denied = tick(previous, { ...normalized, approvedDailyCapUsd: undefined, spentTodayUsd: NaN });
          this.db.query('INSERT INTO simulation_budget(day,spend_cents,reserved_cents) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET spend_cents=excluded.spend_cents,reserved_cents=excluded.reserved_cents').run(day, highWater, newReserved);
          this.db.query('INSERT INTO simulation(id,state,last_ms) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,last_ms=excluded.last_ms').run(JSON.stringify(denied), input.nowMs);
          this.db.exec('COMMIT');
          return denied;
        }
      }
      if (Number.isSafeInteger(highWater) || newReserved > 0) this.db.query('INSERT INTO simulation_budget(day,spend_cents,reserved_cents) VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET spend_cents=excluded.spend_cents,reserved_cents=excluded.reserved_cents').run(day, Number.isSafeInteger(highWater) ? highWater : budget?.spend_cents ?? 0, newReserved);
      this.db.query('INSERT INTO simulation(id,state,last_ms) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,last_ms=excluded.last_ms').run(JSON.stringify(next), input.nowMs);
      this.db.exec('COMMIT');
      return next;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  board(state: State): string { return boardLine(state); }
  close(): void { this.db.close(); }
}

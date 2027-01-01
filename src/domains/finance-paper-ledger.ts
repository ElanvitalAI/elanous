import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { evaluatePaperRule } from './trade-mandate.js';

export interface PaperRuleLimits {
  dailyLimit: number | null;
  lossLimit: number | null;
}

function parseLimits(raw: unknown): PaperRuleLimits {
  if (raw === undefined) throw new Error('Paper rule limits are missing');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid paper rule limits');
  const obj = raw as Record<string, unknown>;
  const rawDaily = obj.dailyOrderLimit ?? obj.dailyLimit ?? obj.maxDailyOrders;
  const rawLoss = obj.lossLimit ?? obj.maxLoss ?? obj.maxLossAmount;
  let dailyLimit: number | null = null;
  if (rawDaily !== undefined && rawDaily !== null) {
    if (typeof rawDaily !== 'number' || !Number.isSafeInteger(rawDaily) || rawDaily < 0) {
      throw new Error('Invalid daily limit');
    }
    dailyLimit = rawDaily;
  }
  let lossLimit: number | null = null;
  if (rawLoss !== undefined && rawLoss !== null) {
    if (typeof rawLoss !== 'number' || !Number.isFinite(rawLoss) || rawLoss < 0) {
      throw new Error('Invalid loss limit');
    }
    lossLimit = rawLoss;
  }
  return { dailyLimit, lossLimit };
}

function parseEventDay(event: Record<string, unknown>): string {
  if (event.day !== undefined) {
    if (typeof event.day !== 'string' || !event.day.trim()) throw new Error('Invalid event day');
    return event.day.trim();
  }
  if (event.timestamp !== undefined) {
    if (typeof event.timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(event.timestamp.trim())) {
      throw new Error('Invalid event timestamp');
    }
    return event.timestamp.trim().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

function parseEventLoss(event: Record<string, unknown>): number {
  if (event.loss !== undefined) {
    if (typeof event.loss !== 'number' || !Number.isFinite(event.loss) || event.loss < 0) {
      throw new Error('Invalid event loss');
    }
    return event.loss;
  }
  if (event.pnl !== undefined) {
    if (typeof event.pnl !== 'number' || !Number.isFinite(event.pnl)) throw new Error('Invalid event pnl');
    return event.pnl < 0 ? -event.pnl : 0;
  }
  return 0;
}

function openPaperLedgerDb(root: string): Database {
  const dir = join(root, 'finance');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dir, 'paper-rules.sqlite'), { create: true });
  db.run('PRAGMA busy_timeout = 5000');
  db.run('CREATE TABLE IF NOT EXISTS decisions (event_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT NOT NULL)');
  db.run('CREATE TABLE IF NOT EXISTS rule_state (id INTEGER PRIMARY KEY CHECK (id = 1), stopped INTEGER NOT NULL DEFAULT 0, stop_reason TEXT, stopped_at TEXT, epoch INTEGER NOT NULL DEFAULT 1, reopened_at TEXT)');
  db.run('CREATE TABLE IF NOT EXISTS ledger_events (event_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, day TEXT NOT NULL, matched INTEGER NOT NULL, loss REAL NOT NULL)');
  db.run('CREATE TABLE IF NOT EXISTS workspace_limits (id INTEGER PRIMARY KEY CHECK (id = 1), limits TEXT NOT NULL)');
  db.run('INSERT OR IGNORE INTO rule_state (id, stopped, epoch) VALUES (1, 0, 1)');
  return db;
}

/** Explicitly reopen stopped paper rules for this workspace, starting a fresh limit epoch. */
export function reopenPaperRules(root: string): Record<string, unknown> {
  const db = openPaperLedgerDb(root);
  try {
    return db.transaction(() => {
      const now = new Date().toISOString();
      db.query('UPDATE rule_state SET stopped = 0, stop_reason = NULL, stopped_at = NULL, epoch = epoch + 1, reopened_at = ? WHERE id = 1').run(now);
      const state = db.query('SELECT stopped, epoch, reopened_at FROM rule_state WHERE id = 1').get() as { stopped: number; epoch: number; reopened_at: string };
      return { reopened: true, stopped: state.stopped !== 0, epoch: state.epoch, reopenedAt: state.reopened_at };
    }).immediate();
  } finally { db.close(); }
}

/** Inspect durable stop/open state for paper rules in this workspace. */
export function getPaperRuleState(root: string): { stopped: boolean; stopReason: string | null; epoch: number; reopenedAt: string | null } {
  const db = openPaperLedgerDb(root);
  try {
    const state = db.query('SELECT stopped, stop_reason, epoch, reopened_at FROM rule_state WHERE id = 1').get() as {
      stopped: number; stop_reason: string | null; epoch: number; reopened_at: string | null;
    };
    return { stopped: state.stopped !== 0, stopReason: state.stop_reason, epoch: state.epoch, reopenedAt: state.reopened_at };
  } finally { db.close(); }
}

function resolvePaperRuleLimits(db: Database, limitsValue: unknown, rule: Record<string, unknown>): PaperRuleLimits {
  if (limitsValue !== undefined) return parseLimits(limitsValue);
  if (rule.limits !== undefined) return parseLimits(rule.limits);
  const saved = db.query('SELECT limits FROM workspace_limits WHERE id = 1').get() as { limits: string } | null;
  return parseLimits(saved ? JSON.parse(saved.limits) : undefined);
}

/** One durable decision per event in this workspace, enforcing daily and loss stops. No broker or external effect is involved. */
export function recordPaperRule(root: string, ruleValue: unknown, eventValue: unknown, limitsValue?: unknown): Record<string, unknown> {
  const result = evaluatePaperRule(ruleValue, eventValue);
  const rule = ruleValue as Record<string, unknown>, event = eventValue as Record<string, unknown>;
  const db = openPaperLedgerDb(root);
  const day = parseEventDay(event);
  const eventLoss = parseEventLoss(event);
  const eventId = (event.id as string).trim();
  // Only semantic input fields participate; object key order and surrounding whitespace do not.
  const fingerprint = createHash('sha256').update(JSON.stringify([
    (rule.symbol as string).trim().toUpperCase(), rule.side, rule.when, rule.price, rule.quantity,
    eventId, (event.symbol as string).trim().toUpperCase(), event.price,
  ])).digest('hex');
  let outcome: { kind: 'recorded'; payload: Record<string, unknown> } | { kind: 'stopped'; reason: string };
  try {
    outcome = db.transaction(() => {
      const existing = db.query('SELECT fingerprint, result FROM decisions WHERE event_id = ?').get(eventId) as { fingerprint: string; result: string } | null;
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error('Event identity already used with different rule or event data');
        const stored = JSON.parse(existing.result) as unknown;
        if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Invalid paper decision record');
        return { kind: 'recorded' as const, payload: { ...stored, replayed: true } };
      }
      const limits = resolvePaperRuleLimits(db, limitsValue, rule);
      if (limitsValue !== undefined || rule.limits !== undefined) {
        db.query('INSERT INTO workspace_limits (id, limits) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET limits = excluded.limits')
          .run(JSON.stringify(limitsValue !== undefined ? limitsValue : rule.limits));
      }
      const state = db.query('SELECT stopped, stop_reason, epoch FROM rule_state WHERE id = 1').get() as {
        stopped: number; stop_reason: string | null; epoch: number;
      };
      if (state.stopped !== 0) {
        return { kind: 'stopped' as const, reason: state.stop_reason ?? 'limit_reached' };
      }
      const willOrder = result.matched === true ? 1 : 0;
      const dayStats = db.query('SELECT count(*) AS n FROM ledger_events WHERE epoch = ? AND day = ? AND matched = 1').get(state.epoch, day) as { n: number };
      const lossStats = db.query('SELECT COALESCE(SUM(loss), 0) AS total_loss FROM ledger_events WHERE epoch = ?').get(state.epoch) as { total_loss: number };
      if (limits.dailyLimit !== null && willOrder === 1 && dayStats.n >= limits.dailyLimit) {
        db.query('UPDATE rule_state SET stopped = 1, stop_reason = ?, stopped_at = ? WHERE id = 1').run('daily_limit', new Date().toISOString());
        return { kind: 'stopped' as const, reason: 'daily_limit' };
      }
      if (limits.lossLimit !== null && eventLoss > 0 && limits.lossLimit === 0) {
        db.query('UPDATE rule_state SET stopped = 1, stop_reason = ?, stopped_at = ? WHERE id = 1').run('loss_limit', new Date().toISOString());
        return { kind: 'stopped' as const, reason: 'loss_limit' };
      }
      db.query('INSERT INTO decisions (event_id, fingerprint, result) VALUES (?, ?, ?)').run(eventId, fingerprint, JSON.stringify(result));
      db.query('INSERT INTO ledger_events (event_id, epoch, day, matched, loss) VALUES (?, ?, ?, ?, ?)').run(eventId, state.epoch, day, willOrder, eventLoss);
      const nextDayOrders = dayStats.n + willOrder;
      const nextTotalLoss = lossStats.total_loss + eventLoss;
      if (limits.dailyLimit !== null && willOrder === 1 && nextDayOrders >= limits.dailyLimit) {
        db.query('UPDATE rule_state SET stopped = 1, stop_reason = ?, stopped_at = ? WHERE id = 1').run('daily_limit', new Date().toISOString());
      } else if (limits.lossLimit !== null && (limits.lossLimit === 0 ? nextTotalLoss > 0 : nextTotalLoss >= limits.lossLimit)) {
        db.query('UPDATE rule_state SET stopped = 1, stop_reason = ?, stopped_at = ? WHERE id = 1').run('loss_limit', new Date().toISOString());
      }
      return { kind: 'recorded' as const, payload: { ...result, replayed: false } };
    }).immediate();
  } finally { db.close(); }
  if (outcome.kind === 'stopped') {
    throw new Error(`Paper rules are stopped (${outcome.reason}); reopen explicitly to resume`);
  }
  return outcome.payload;
}

// HQ-ACP-RELAY — what the relay spent and for whom: the audit rows (<state>/brain-relay/audit.jsonl) folded per backend.
// Shown by `eln brain relay usage` and as the «relay» lines under `eln usage`'s pace table (the payer windows above already count
// these turns — this says how much of each window went to spot capsules, and how often the relay said no).
import { readFileSync } from 'node:fs';
import type { RelayAuditRow } from './server.js';

export interface RelayUsageRow {
  backend: string;
  turns: number;
  ok: number;
  errors: number;
  refused: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** turns whose backend reported no token usage — their tokens are unknown, not 0 (the in/out totals are then a lower bound) */
  usageMissing: number;
  capsules: number;
  p50Ms: number | null;
  /** turns per HQ account that answered («?» = the row names none) */
  accounts: Record<string, number>;
}
export interface RelayUsage { sinceMs: number; rows: RelayUsageRow[]; refusals: Record<string, number>; closed: number }

const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]!; };

/** Pure: fold audit rows at or after `sinceMs`. Rows without a backend (door refusals · status · close) count in `refusals` / `closed`. */
export function summarizeRelayAudit(rows: readonly RelayAuditRow[], sinceMs: number): RelayUsage {
  const by = new Map<string, { r: RelayUsageRow; ms: number[]; caps: Set<string> }>();
  const refusals: Record<string, number> = {};
  let closed = 0;
  for (const row of rows) {
    const at = Date.parse(row.at);
    if (!Number.isFinite(at) || at < sinceMs) continue;
    if (row.outcome === 'closed') { closed++; continue; }
    if (row.outcome === 'refused') refusals[row.code ?? 'refused'] = (refusals[row.code ?? 'refused'] ?? 0) + 1;
    if (!row.backend) continue;
    let b = by.get(row.backend);
    if (!b) { b = { r: { backend: row.backend, turns: 0, ok: 0, errors: 0, refused: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, usageMissing: 0, capsules: 0, p50Ms: null, accounts: {} }, ms: [], caps: new Set() }; by.set(row.backend, b); }
    if (row.outcome === 'refused') { b.r.refused++; continue; }
    b.r.turns++;
    b.r.accounts[row.account ?? '?'] = (b.r.accounts[row.account ?? '?'] ?? 0) + 1;
    if (row.outcome === 'ok') { b.r.ok++; b.ms.push(row.ms); } else b.r.errors++;
    b.r.toolCalls += row.toolCalls ?? 0;
    // a turn with no reported usage is counted as missing — never folded in as a real 0
    if (row.inputTokens == null || row.outputTokens == null) b.r.usageMissing++;
    b.r.inputTokens += row.inputTokens ?? 0;
    b.r.outputTokens += row.outputTokens ?? 0;
    b.caps.add(`${row.peer ?? '-'}/${row.capsule}`);
  }
  const out = [...by.values()].map(({ r, ms, caps }) => ({ ...r, capsules: caps.size, p50Ms: median(ms) })).sort((a, b) => b.turns - a.turns);
  return { sinceMs, rows: out, refusals, closed };
}

/** Null means the audit file is absent. An existing empty file yields an empty array. */
export function readRelayAudit(path: string): RelayAuditRow[] | null {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const rows: RelayAuditRow[] = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { rows.push(JSON.parse(line) as RelayAuditRow); } catch { /* a torn line */ } }
  return rows;
}

/** Pure: the lines (empty when the relay served nothing in the window — no noise under `eln usage`). */
export function relayUsageLines(u: RelayUsage, windowLabel: string): string[] {
  if (!u.rows.length && !Object.keys(u.refusals).length && !u.closed) return [];
  const out = [`HQ relay (spot capsules · ${windowLabel})  backend  turns ok/err  refused  tools  tokens in/out  capsules  p50`];
  for (const r of u.rows) out.push(`  ${r.backend.padEnd(8)} ${String(r.turns).padStart(5)} ${`${r.ok}/${r.errors}`.padStart(7)} ${String(r.refused).padStart(8)} ${String(r.toolCalls).padStart(6)} ${`${r.inputTokens}/${r.outputTokens}${r.usageMissing ? '+?' : ''}`.padStart(14)} ${String(r.capsules).padStart(9)}  ${r.p50Ms === null ? '-' : `${(r.p50Ms / 1000).toFixed(1)}s`}`);
  const ref = Object.entries(u.refusals).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ');
  if (ref) out.push(`  refused: ${ref}`);
  const who = u.rows.filter(r => Object.keys(r.accounts).some(a => a !== '?')).map(r => `${r.backend} ${Object.entries(r.accounts).map(([a, n]) => `${a} ${n}`).join(', ')}`).join(' · ');
  if (who) out.push(`  accounts: ${who}`);
  const missing = u.rows.filter(r => r.usageMissing).map(r => `${r.backend} ${r.usageMissing}`).join(' · ');
  if (missing) out.push(`  +? = turns with no reported usage (tokens unknown, totals are a lower bound): ${missing}`);
  if (u.closed) out.push(`  sessions closed (idle · close): ${u.closed}`);
  return out;
}

/** The live lines for `eln usage` (last 24 h of this host's relay audit) · [] when this host runs no relay. Never throws. */
export function liveRelayUsageLines(nowMs = Date.now()): string[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { relayAuditPath } = require('./serve.js') as typeof import('./serve.js');
    return relayUsageLines(summarizeRelayAudit(readRelayAudit(relayAuditPath()) ?? [], nowMs - 24 * 3_600_000), '24h');
  } catch { return []; }
}

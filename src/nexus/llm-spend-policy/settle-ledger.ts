/**
 * NEXUS · LLM spend-gate settle ledger (`spend-settle.jsonl`) — LLM-SPEND-LEASE-ISSUE (0.4.6 · P1).
 *
 * Persists every settled credit-row call (`callId · at · row · role · usd`, values-free, zero secrets)
 * under `<policyDir>/spend-settle.jsonl` and aggregates daily/monthly/per-role spend totals back into
 * `LlmSpendRowState.spend` so `spendCap` actually enforces settled credit spend across calls.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withFileLockSync } from '../../storage/file-lock.js';
import { llmSpendPolicyDir } from './ledger.js';
import type { CreditSpendState, LlmSpendPolicyDoc, LlmSpendPolicyRole, LlmSpendRowState } from './types.js';
import { isLlmSpendPolicyRole } from './types.js';

export const SPEND_SETTLE_FILE = 'spend-settle.jsonl';

export interface SettledSpendEntry {
  readonly callId: string;
  readonly at: string;
  readonly row: string;
  readonly role: LlmSpendPolicyRole;
  readonly usd: number;
}

export function spendSettleFile(dir: string): string {
  return join(dir, SPEND_SETTLE_FILE);
}

export function isSettledSpendEntry(value: unknown): value is SettledSpendEntry {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  return typeof c.callId === 'string' && c.callId.length > 0
    && typeof c.at === 'string' && Number.isFinite(Date.parse(c.at))
    && typeof c.row === 'string' && c.row.length > 0
    && isLlmSpendPolicyRole(c.role)
    && typeof c.usd === 'number' && Number.isFinite(c.usd) && c.usd >= 0;
}

/** Append one settled credit-call record atomically under file lock (allowlisted fields only). */
export async function appendSettledSpend(entry: SettledSpendEntry, dirOverride?: string): Promise<SettledSpendEntry> {
  if (!isSettledSpendEntry(entry)) {
    throw new Error('appendSettledSpend: invalid settle record');
  }
  const safe: SettledSpendEntry = {
    callId: entry.callId,
    at: entry.at,
    row: entry.row,
    role: entry.role,
    usd: Number(entry.usd.toFixed(6)),
  };
  const dir = await llmSpendPolicyDir(dirOverride);
  const file = spendSettleFile(dir);
  mkdirSync(dirname(file), { recursive: true });
  return withFileLockSync(`${file}.lock`, () => {
    appendFileSync(file, `${JSON.stringify(safe)}\n`, 'utf8');
    try { chmodSync(file, 0o600); } catch { /* best-effort permissions */ }
    return safe;
  });
}

/** Read all valid settled spend records (torn lines skipped fail-soft). */
export async function readSettledSpend(dirOverride?: string): Promise<SettledSpendEntry[]> {
  const dir = await llmSpendPolicyDir(dirOverride);
  const file = spendSettleFile(dir);
  if (!existsSync(file)) return [];
  const out: SettledSpendEntry[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isSettledSpendEntry(parsed)) out.push(parsed);
    } catch { /* skip torn line */ }
  }
  return out;
}

function utcDayPrefix(isoOrDate: Date | string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  return d.toISOString().slice(0, 10);
}

function utcMonthPrefix(isoOrDate: Date | string): string {
  const d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
  return d.toISOString().slice(0, 7);
}

/** Aggregate settled spend records into per-row `CreditSpendState` for today (UTC) and this month (UTC). */
export function summarizeSettledSpend(
  policy: LlmSpendPolicyDoc,
  records: readonly SettledSpendEntry[],
  now: Date,
): LlmSpendRowState[] {
  const today = utcDayPrefix(now);
  const month = utcMonthPrefix(now);
  const out: LlmSpendRowState[] = [];

  for (const [rowKey, row] of Object.entries(policy.providers)) {
    if (row.kind !== 'credit') continue;
    let todayUsd = 0;
    let monthUsd = 0;
    const byRole: Partial<Record<LlmSpendPolicyRole, { todayUsd: number; monthUsd: number }>> = {};

    for (const r of records) {
      if (r.row !== rowKey) continue;
      const inMonth = utcMonthPrefix(r.at) === month;
      const inDay = utcDayPrefix(r.at) === today;
      if (!inMonth && !inDay) continue;
      if (inMonth) monthUsd = Number((monthUsd + r.usd).toFixed(6));
      if (inDay) todayUsd = Number((todayUsd + r.usd).toFixed(6));
      const cur = byRole[r.role] ?? { todayUsd: 0, monthUsd: 0 };
      if (inMonth) cur.monthUsd = Number((cur.monthUsd + r.usd).toFixed(6));
      if (inDay) cur.todayUsd = Number((cur.todayUsd + r.usd).toFixed(6));
      byRole[r.role] = cur;
    }

    const spend: CreditSpendState = {
      todayUsd,
      monthUsd,
      ...(Object.keys(byRole).length > 0 ? { byRole } : {}),
      source: 'settle-ledger',
      observedAt: now.toISOString(),
    };
    out.push({ row: rowKey, provider: row.provider, spend });
  }
  return out;
}

/** RowStateObserver bridging settled credit spend into the live spend gate. */
export function createSettledSpendObserver(
  readPolicy: () => Promise<LlmSpendPolicyDoc | null>,
  dirOverride?: string,
  now: () => Date = () => new Date(),
): () => Promise<LlmSpendRowState[]> {
  return async () => {
    const policy = await readPolicy();
    if (policy === null) return [];
    const records = await readSettledSpend(dirOverride);
    return summarizeSettledSpend(policy, records, now());
  };
}

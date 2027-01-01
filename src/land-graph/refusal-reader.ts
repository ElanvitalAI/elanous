import { isLedgerRefusal } from './refusal-events.js';

export interface RefusalEvent {
  readonly at?: string;
  readonly event?: string;
  readonly action?: string;
  readonly verdict?: string;
  readonly pr?: number;
  readonly head?: string;
  readonly cls?: string;
  readonly why?: string;
  readonly synthetic?: boolean;
  readonly persist?: boolean;
}

/** Real refusal events in [fromMs, toMs); repeated decisions on a PR@head and reason count once. */
export function refusalEvents<T extends RefusalEvent>(ledger: readonly T[], train: readonly T[], fromMs: number, toMs: number): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const row of [...ledger, ...train]) {
    const at = Date.parse(row.at ?? '');
    if (!Number.isFinite(at) || at < fromMs || at >= toMs || row.synthetic || row.persist) continue;
    const decision = row.event === 'decision' && isLedgerRefusal(row);
    if (!(isLedgerRefusal(row) || row.event === 'train.parked' || (row.event === 'train.hand-verdict' && row.verdict === 'red'))) continue;
    if (decision && Number.isInteger(row.pr) && row.head) {
      const key = JSON.stringify([row.pr, row.head, row.why ?? row.cls ?? '']);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    result.push(row);
  }
  return result;
}

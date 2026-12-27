// A conductor turn must not replace an unreadable ledger with an empty one.
import { readLargeJson } from '../large-json.js';
import type { Ledger } from './graph-nodes.js';

/** Preserve accepted ask rows when a writer saves a snapshot read before another intake.
 * Accepted rows are the durable hand-off from the fleet door; a whole-ledger stale save
 * must not make that hand-off disappear. Rows with a later progress timestamp are newer
 * and win; on equal timestamps retain the writer's transition (turns serialize writers). */
export function mergeAcceptedGoalRows<T extends { askRunId?: unknown; at?: unknown; progressAt?: unknown }>(path: string, goals: Record<string, T>): Record<string, T> {
  const current = readConductorLedger(path).goals;
  if (!current || typeof current !== 'object' || Array.isArray(current)) return goals;
  const stamp = (row: T): number => {
    const value = typeof row.progressAt === 'string' ? row.progressAt : typeof row.at === 'string' ? row.at : '';
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const merged = { ...goals };
  for (const [id, raw] of Object.entries(current)) {
    const row = raw as unknown as T;
    if (typeof row?.askRunId !== 'string') continue;
    const incoming = merged[id];
    if (!incoming || stamp(incoming) < stamp(row)) merged[id] = row;
  }
  return merged;
}

export function readConductorLedger(path: string): Partial<Ledger> {
  try {
    const value: unknown = readLargeJson(path);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value as Partial<Ledger>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`Unreadable conductor ledger ${path}`, { cause: error });
  }
}

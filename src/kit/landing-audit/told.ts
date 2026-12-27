// PR-FIX-MAIL-REACHES-REPAIR (12-23): the owner of repairs is told about a pull request once a day (land-refusal incidents, the check desk's
// open findings). A mail is not a repair: 60 of 114 open pull requests with open findings had none, and nobody counted it. Each hourly audit
// counts the told ones that are still open and have no repair goal. It launches nothing: the repair lines read the list.
import { readLargeJson } from '../large-json.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalMessageAddress } from '../../msg/msg-address.js';
import { openMsgStore } from '../../msg/msg-store.js';

export interface ToldPolicy { readonly to: string; readonly from: readonly string[]; readonly look_back_h: number; readonly answer_min: number; readonly goal_prefix: string }
export interface Told {
  /** pull requests the repair owner was told about in the window */
  readonly told: number;
  readonly open: number; readonly repaired: number;
  /** told longer ago than `answer_min`, still open, no repair goal — oldest first */
  readonly unanswered: readonly number[];
}

export function parseTold(raw: unknown): ToldPolicy {
  const o = (raw ?? {}) as Record<string, unknown>;
  const num = (k: string): number => { const v = o[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`op-landing-audit: told.${k} must be a positive number`); return v; };
  const str = (v: unknown, k: string): string => { if (typeof v !== 'string' || !v) throw new Error(`op-landing-audit: told.${k} required`); return v; };
  if (!Array.isArray(o.from) || !o.from.length) throw new Error('op-landing-audit: told.from must name the senders');
  return { to: str(o.to, 'to'), from: o.from.map(x => str(x, 'from')), look_back_h: num('look_back_h'), answer_min: num('answer_min'), goal_prefix: str(o.goal_prefix, 'goal_prefix') };
}

/** null = one of the three ledgers could not be read: «not measured», never zero. */
export function toldWithoutRepair(stateRoot: string, nowMs: number, p: ToldPolicy, open: ReadonlySet<number> | null): Told | null {
  const mailPath = join(stateRoot, 'msg', 'messages.db'); const goalPath = join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json');
  if (!open || !existsSync(mailPath) || !existsSync(goalPath)) return null;
  const first = new Map<number, number>();
  const goals = new Set<number>();
  try {
    const store = openMsgStore(mailPath);
    try {
      const to = canonicalMessageAddress(p.to);
      for (const m of store.listCreatedBetween(new Date(nowMs - p.look_back_h * 3_600_000).toISOString(), new Date(nowMs).toISOString())) { // not-policy: unit conversion
        if (canonicalMessageAddress(m.to) !== to || !p.from.includes(m.from)) continue;
        const pr = Number(/^pr-(\d+)-/u.exec(m.correlationId ?? '')?.[1] ?? /\bPR #(\d+)/u.exec(m.body)?.[1]);
        if (pr && !first.has(pr)) first.set(pr, Date.parse(m.createdAt));
      }
    } finally { store.close(); }
    for (const g of Object.values(readLargeJson<{ goals: Record<string, { id?: string }> }>(goalPath).goals)) {
      if (g.id?.startsWith(p.goal_prefix)) goals.add(Number(g.id.slice(p.goal_prefix.length)));
    }
  } catch { return null; }
  const live = [...first].filter(([pr]) => open.has(pr));
  const late = nowMs - p.answer_min * 60_000; // not-policy: unit conversion
  return { told: first.size, open: live.length, repaired: live.filter(([pr]) => goals.has(pr)).length,
    unanswered: live.filter(([pr, at]) => at <= late && !goals.has(pr)).sort((a, b) => a[1] - b[1]).map(([pr]) => pr) };
}

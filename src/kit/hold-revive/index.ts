// DR-RAIL-FREEZE-TTL (P0 · GUARDIAN · OP 12-14 00:4x) — when a freeze HOLD expires (its graph died before the end node), revive
// exactly the triggers it paused. The freeze row is written by the drill's start node (graphs/hq/dr-failover.yaml r0-rail-freeze:
// `eln hold add --owner GUARDIAN --cells DR-RAIL-FREEZE-TTL --expires 4h --unlock 'revive-triggers:<ids> · …'`); the end node
// revives and lifts it. This kit is the safety net both sweep doors call (`eln hold expire` · the judge butler's sweep).
//
// Self-healing, not one-shot: every sweep re-derives the pending revives from STATE (expired freeze HOLDs × registry rows), so a
// revive that failed — or a process that died between «expire» and «revive» — is retried by the next sweep (no extra record).
// Guards: only a trigger that is retired NOW and was retired inside that HOLD's window (registry updated_at between the HOLD's
// creation and its close) — a trigger someone retired later on purpose stays retired · a trigger another ACTIVE freeze HOLD still
// names is left alone · only within `windowMs` after the expiry (default 7 days — a registry outage longer than a day still heals; the
// retired-later guard, not the window, is what protects a trigger someone retired on purpose).
import type { Hold } from '../../hold-ledger/hold-ledger.js';
import { reviveTriggersOf } from '../../hold-ledger/hold-ledger.js';

export interface TriggerRow { readonly stage: string; readonly updatedAt: string }
export interface TriggerReviver { row(id: string): TriggerRow | null; revive(id: string): void }
export interface HoldReviveRow { readonly hold: string; readonly trigger: string; readonly result: 'revived' | 'not-retired' | 'retired-later' | 'held-by-active' | 'unknown' | 'error'; readonly detail?: string }

export function reviveExpiredHoldTriggers(holds: readonly Hold[], reviver: TriggerReviver, nowMs: number, windowMs = 7 * 24 * 3_600_000): HoldReviveRow[] {
  const activeNamed = new Set(holds.filter((h) => h.state === 'active' && Date.parse(h.expiresAt) > nowMs).flatMap((h) => reviveTriggersOf(h.unlock)));
  const out: HoldReviveRow[] = [];
  for (const h of holds) {
    const ids = reviveTriggersOf(h.unlock);
    if (!ids.length || h.state !== 'expired') continue;
    const closed = Date.parse(h.closedAt ?? h.expiresAt);
    if (!(nowMs - closed <= windowMs)) continue;
    for (const t of ids) {
      try {
        if (activeNamed.has(t)) { out.push({ hold: h.id, trigger: t, result: 'held-by-active' }); continue; }
        const r = reviver.row(t);
        if (!r) { out.push({ hold: h.id, trigger: t, result: 'unknown' }); continue; }
        if (r.stage !== 'retired') { out.push({ hold: h.id, trigger: t, result: 'not-retired', detail: r.stage }); continue; }
        const at = Date.parse(r.updatedAt);
        if (!(at >= Date.parse(h.createdAt) - 5 * 60_000 && at <= closed)) { out.push({ hold: h.id, trigger: t, result: 'retired-later', detail: r.updatedAt }); continue; }
        reviver.revive(t); out.push({ hold: h.id, trigger: t, result: 'revived' });
      } catch (e) { out.push({ hold: h.id, trigger: t, result: 'error', detail: String(e).slice(0, 160) }); }
    }
  }
  return out;
}

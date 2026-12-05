// kit/case-ledger — one «episode» = the unresolved cases of one subject group (e.g. every window case of one loop). Shared, pure.
// DEAD-LOOP-DEPUTY (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04 · landing-heal 예외 2928분 · 시도 0): an escalated case was the end
// of the line — the owner card was the last act and the loop stayed dead for two days. A deputy retries a still-dead episode every
// `everyMin` (its own note rows on the cases are the clock); a newer case of an episode whose owner already has a card folds into it.
import type { Case } from './index.js';

/** The why prefix of the deputy's note rows (and the plan's why) — the clock of `deputyDue`. */
export const DEPUTY_PREFIX = 'deputy';

/** Whether the deputy acts now on this episode: it has been unresolved ≥ `everyMin` (oldest unresolved case) and the deputy's last
 *  note on any case of the group is ≥ `everyMin` old. `ageMin` = how long the episode has been dead. */
export function deputyDue(group: readonly Case[], everyMin: number, now: number): { due: boolean; ageMin: number } {
  const open = group.filter(c => c.state !== 'resolved');
  if (!open.length) return { due: false, ageMin: 0 };
  const since = Math.min(...open.map(c => Date.parse(c.detectedAt)));
  const ageMin = Math.max(0, Math.round((now - since) / 60_000));
  const every = everyMin * 60_000;
  if (now - since < every) return { due: false, ageMin };
  const last = Math.max(0, ...group.flatMap(c => c.history.filter(h => h.why.startsWith(DEPUTY_PREFIX)).map(h => Date.parse(h.at))));
  return { due: now - last >= every, ageMin };
}

/** Another case of the group already escalated (its owner has the card) — a new case of the same episode folds into it. */
export function escalatedPeer(group: readonly Case[], selfId: string): Case | null {
  return group.find(c => c.id !== selfId && c.state === 'escalated') ?? null;
}

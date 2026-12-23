import { debug } from '../../debug/log.js';
import type { LlmStateEvent, LlmOverrideSet } from '../../resource-ledger/llm-policy-events.js';
import { loadLlmAccountPack, type LlmAccountPack } from './llm-accounts.js';
import { remoteHandHqEln } from '../remote-hand/hq-ledger.js';
import type { AutoPaidDay } from './auto-paid.js';
import { setOverride } from './llm-override.js';
import { CODEX_PROVIDER_ID } from '../../agent-mission/codex-cli-home.js';
import { raise, type IncidentIo } from '../incident/index.js';

export const CREDIT_BURN_KEY = 'codex-credit-burn-sibling-room';

/** Cheap probe: the credit-burn sample is due (only where burn ports exist — no ports, nothing to sample). This is a sampling
 *  cadence, not a level change: the guardian pulse folds it into a fuel pass without renaming a more specific cause (fuel-reset). */
export function creditBurnDue(p: { readonly now: Date; readonly sent: Readonly<Record<string, string>>; readonly creditBurn?: unknown }): boolean {
  if (!p.creditBurn || remoteHandHqEln()) return false;
  try {
    const min = loadLlmAccountPack().pack?.levels.creditBurnAlertMin;
    const last = p.sent['codex-credit-burn-sampled'];
    return min !== undefined && (!last || p.now.getTime() - Date.parse(last) >= min * 60_000);
  } catch { return false; }
}
export interface CreditBurnPorts {
  incident: IncidentIo | null;
  alert(body: string): boolean;
  /** Account → observed live sources. An unreachable host stays unknown. */
  sources?: Readonly<Record<string, readonly string[]>>;
  /** PAID-USE-ALERT — today's automatic paid use per host (null = the host did not answer). */
  autoPaid?(day: string): Readonly<Record<string, AutoPaidDay | null>>;
}
export interface BurnTick {
  now: Date; previous: LlmStateEvent | null; current: LlmStateEvent; pack: LlmAccountPack;
  sent: Readonly<Record<string, string>>; mark(key: string, value: string): void;
  active: readonly LlmOverrideSet[]; resets: ReadonlySet<string>; ledger: string; ports: CreditBurnPorts;
}
/** Fuel tick entry: preserve pending episodes before advancing samples; retry failed effects, dedupe successful ones. */
export function watchCodexCreditBurn(t: BurnTick): void {
  const threshold = t.pack.levels.creditBurnSiblingLevel;
  if (threshold === undefined) return;
  const accounts = Object.keys(t.pack.providers[CODEX_PROVIDER_ID]?.accounts ?? {}).map(a => `${CODEX_PROVIDER_ID}:${a}`);
  for (const id of accounts) {
    const key = `${CREDIT_BURN_KEY}:${id}`;
    const before = t.previous?.credits?.[`${id}:credits`]?.balance;
    const balance = t.current.credits?.[`${id}:credits`]?.balance;
    const drop = before !== undefined && balance !== undefined ? Math.max(0, before - balance) : 0;
    const live = t.ports.sources?.[id] ?? [];
    const span = t.previous ? ` between ${t.previous.at.slice(11, 16)} and ${t.now.toISOString().slice(11, 16)} UTC` : '';
    const sibling = accounts.find(a => a !== id && t.current.levels[a] && Number(t.current.levels[a]!.level.slice(1)) < threshold);
    if (t.resets.has(id)) t.mark(key, '');
    // Credits left an account somebody already banned: the ban did not reach whoever is spending. Not tied to sibling room or
    // to an episode already reported — one P0 per UTC hour while it goes on.
    const ban = t.active.find(o => ['credits_deny', 'skip'].includes(o.action) && (o.scope === id || o.scope === `${id}:credits`) && Date.parse(o.at) < Date.parse(t.previous?.at ?? o.at));
    const leakKey = `${CREDIT_BURN_KEY}:leak:${id}:${t.now.toISOString().slice(0, 13)}`;
    if (drop > 0 && ban && t.sent[leakKey] !== 'done') {
      debug.log('guardian.fuel', 'codex-credit-leak-through-ban', { account: id, drop, balance, ban: ban.id, sources: live }, { level: 'error' });
      if (t.ports.alert(`P0 ${id}: ${drop} credits spent${span} although ${ban.by} banned it (${ban.id}). Balance ${balance}. Sources: ${live.join(', ') || 'unknown host'}. Some host does not follow the ban.`)) t.mark(leakKey, 'done');
    }
    let episode = !t.resets.has(id) && t.sent[key] ? JSON.parse(t.sent[key]!) as { at: string; body: string } : null;
    if (!episode && sibling && (drop > 0 || (t.current.levels[id]?.level === 'L3' && live.some(s => s === 'HQ hands' || s.startsWith('pad:'))))) {
      episode = { at: t.now.toISOString(), body: `P0 ${id}: ${drop > 0 ? `${drop} credits spent${span}` : 'live CLI at L3'} while ${sibling} has subscription room. Sources: ${live.join(', ') || 'unknown host'}. GUARDIAN is applying credits_deny + skip until reset.` };
      t.mark(key, JSON.stringify(episode));
      debug.log('guardian.fuel', CREDIT_BURN_KEY, { account: id, drop, sibling, sources: live, at: episode.at }, { level: 'error' });
    }
    if (!episode) continue;
    for (const action of ['credits_deny', 'skip'] as const) {
      if (t.active.some(o => o.by === 'GUARDIAN' && o.scope === id && o.action === action && o.ref === key)) continue;
      const result = setOverride({ by: 'GUARDIAN', scope: id, action, why: episode.body, untilEvent: `reset:${id}`, ref: key, now: t.now }, t.ledger);
      if ('error' in result) throw Error(result.error);
    }
    const incidentKey = `${key}:${episode.at}`;
    if (t.sent[`${incidentKey}:incident`] !== 'done' && t.ports.incident) {
      const r = raise(t.ports.incident, { key: incidentKey, severity: 'P0', owner: 'GUARDIAN', by: 'GUARDIAN', detail: episode.body, refs: [key], actionRequired: true }, t.now);
      if (r.outcome !== 'refused') t.mark(`${incidentKey}:incident`, 'done');
    }
    if (t.sent[`${incidentKey}:alert`] !== 'done' && t.ports.alert(episode.body)) t.mark(`${incidentKey}:alert`, 'done');
  }
}

import { watchAutoPaid } from '../kit/resource-facts/auto-paid.js';
import { watchPolicyReach, type ReachRecord } from '../kit/resource-facts/policy-reach.js';
import { creditBurnDue, watchCodexCreditBurn, type CreditBurnPorts } from '../kit/resource-facts/codex-credit-burn.js';
// LLM-PHASE-BY-GUARDIAN — the 연료관's I/O around planFuelPhase (fuel-phase.ts): read pack ⊕ ledger ⊕ usage ⊕ credit balances,
// write the ONE `llm-state` fact, hold/clear its own floor overrides, raise a CEO money card for a phase no YAML budget
// bounds (and carry the CEO's «yes» out as a CEO `mode:` override with the decision id as crown evidence), journal
// transitions · conflicts · stale consumers. Never touches a CEO/OP/RES override; never throws into the pulse.
import { remoteHandHqEln } from '../kit/remote-hand/hq-ledger.js';
import { loadLlmAccountPack, type LlmAccountPack } from '../kit/resource-facts/llm-accounts.js';
import { foldOverrides, judgeConsumers, latestState, llmAccountDecision, readAppliedReports, readLlmPolicyEvents, resetLlmDecisionCache } from '../kit/resource-facts/llm-decide.js';
import { evaluateWeeklySubscriptionPacing, type WeeklyPacingSummary } from '../kit/resource-facts/llm-mix.js';
import { clearOverride, setOverride } from '../kit/resource-facts/llm-override.js';
import { dayKey, readJournalPolicy, type JournalRow } from '../loop-agent/journal.js';
import type { UsageAccount } from './fuel.js';
import type { LlmStateEvent } from '../resource-ledger/llm-policy-events.js';
import { planFuelPhase, prepaidBalances, type FuelPhasePlan } from './fuel-phase.js';
import { paidBackBy, watchPaidStop, watchSpendUnread } from '../kit/resource-facts/key-spend.js';
import { gp } from './def.js';
import { detectWindowResets, readWindowObs, resetLine, WINDOW_OBS_MARK, type WindowReset } from '../kit/resource-facts/llm-window-reset.js';
import { acpWindowRows } from '../statusline/sources/llm-usage.js';

/** How many recent llm-state rows the pace trend reads (each row's `at` = its observation time) — policy key
 *  `fuel_pace_history_rows` (15 min window ÷ 5 min poll ≈ 3–4 rows, ×4 margin for a slower cadence). */
const paceHistoryRows = (): number => Math.max(1, gp('fuel_pace_history_rows'));
/** Providers paid only from a prepaid balance (no subscription window) with a daily budget. */
const prepaidProviders = (pack: LlmAccountPack): string[] => Object.entries(pack.providers)
  .filter(([, v]) => Object.values(v.accounts).some(a => a.capPercent === null && a.dailyCreditBudget !== null)).map(([name]) => name);

export interface PhaseCard {
  readonly title: string; readonly category: 'money';
  readonly scqa: { readonly s: string; readonly c: string; readonly q: string; readonly a: string };
  readonly options: ReadonlyArray<{ readonly key: string; readonly label: string; readonly consequence: string; readonly refuses?: true }>;
  readonly recommendation: { readonly option: string; readonly why: string };
  readonly raisedBy: { readonly agent: string }; readonly refs: readonly string[];
}
export interface FuelPhasePorts {
  readonly creditBurn?: CreditBurnPorts;
  /** HQ-POLICY-REACH — who holds HQ's overrides now, and send them again (its own process). */
  readonly policyReach?: { readonly record: () => ReachRecord | null; readonly send: () => void };
  readonly now: Date;
  /** The operator's day of `now` (credit budgets are per day). */
  readonly day: string;
  /** Guardian memory marks (`sent`) — what was already raised / journaled. */
  readonly sent: Readonly<Record<string, string>>;
  mark(key: string, value: string): void;
  usage(): readonly UsageAccount[] | null;
  /** `<provider>:<account>` → measured credit balance (absent/null = unknown). */
  credits(): Readonly<Record<string, number | null>>;
  maintenance(): boolean;
  /** Codex accounts of the policy with no stored login (`openai-codex:<name>`). */
  readonly noLogin?: () => ReadonlySet<string>;
  /** Raise a CEO card once per ref — the decision id, or null when it could not be raised. */
  raise(card: PhaseCard, ref: string): string | null;
  /** A raised card's outcome — null while open/unknown. */
  decided(id: string): { readonly choice: string; readonly human: boolean } | null;
  journal(rows: readonly JournalRow[]): void;
  /** LLM-WINDOW-RESET-EVENT: one OP bus line (dedupe key) — absent = journal/log only. */
  announce?(key: string, body: string): void;
  /** Crown check for the CEO override the card's «a» becomes (default = the live decisions ledger: answered «a»). */
  readonly crownApproves?: (ref: string, action: string, scope: string) => boolean;
  /** Credit-pace day ledger root (tests/sims); absent = the codex credential root (same as the rotation reads). */
  readonly paceStateDir?: string;
  /** Ledger path override (tests/sims); absent = the live ledger. */
  readonly ledgerPath?: string;
}
export interface FuelPhaseResult {
  readonly kpi: { readonly value: string; readonly ok: boolean | null };
  readonly actions: readonly string[];
  readonly plan: FuelPhasePlan | null;
  readonly weeklyPacing?: WeeklyPacingSummary;
  /** LLM-WINDOW-RESET-EVENT: the `llm.window.reset` events of this pass (each reset once). */
  readonly resets?: readonly WindowReset[];
}

function capsFromAccountPack(pack: LlmAccountPack, usage: readonly UsageAccount[] | null): Record<string, number | null> {
  const caps: Record<string, number | null> = {};
  for (const [provider, pp] of Object.entries(pack.providers)) {
    for (const [account, ap] of Object.entries(pp.accounts)) {
      caps[`${provider}:${account}`] = ap.capPercent;
    }
  }
  // ACP-PARITY-FUEL-LEDGER: an ACP pool is paced against its brain's cap (the pace rows key it by the pool name as reported).
  for (const r of acpWindowRows(usage ?? [], Object.keys(pack.acpWindows ?? {}))) caps[`${r.brain}:${r.account}`] = pack.acpWindows![r.brain]!.capPercent;
  return caps;
}

const row = (p: FuelPhasePorts, status: JournalRow['status'], action: string, target: string, what: string, why: string, before: string | null = null, after: string | null = null, evidence: readonly string[] = [], undo: string | null = null): JournalRow =>
  ({ v: 1, at: p.now.toISOString(), agent: 'guardian', status, action, target, what, why, before, after, evidence, undo, source: 'tick', by: 'GUARDIAN' });

export const phaseCard = (phase: string, why: string, day: string): PhaseCard => ({
  title: `LLM 국면 ${phase} 진입 승인 (돈)`, category: 'money',
  scqa: { s: `연료관 규칙이 국면 ${phase} 를 원한다 (${why.slice(0, 120)}).`, c: '이 국면은 YAML 예산이 묶지 않는 지출을 연다.',
    q: `${phase} 로 갈까요?`, a: '승인하면 수호자가 대표 mode 오버라이드(이 결정 id)로 들어가고, 거절이면 지금 국면을 유지한다.' },
  options: [
    { key: 'a', label: `${phase} 승인`, consequence: `수호자가 CEO mode:${phase} 오버라이드를 24h 쓴다(이 결정 id 가 근거)` },
    { key: 'b', label: '보류', consequence: '지금 국면 유지 · 작업은 더 싼 경로로 계속', refuses: true },
  ],
  recommendation: { option: 'b', why: '예산 밖 지출은 대표 확인 뒤에만 — 작업은 폴백으로 계속 돈다' },
  raisedBy: { agent: 'guardian' }, refs: [`llm-phase:${phase}`, `day:${day}`],
});

/** CREDIT-PACE-METERING — the measured balances (`openai-codex:<account>`) into the credit-pace day ledger the codex
 *  rotation reads (`creditPaceStatus` · todaySpent = day-open − now). Unknown balances are skipped; never throws. */
export function recordObservedCredits(credits: Readonly<Record<string, number | null>>, now: Date, stateDir?: string): void {
  const balances: Record<string, number> = {};
  for (const [id, b] of Object.entries(credits)) {
    const m = /^openai-codex:(.+)$/u.exec(id);
    if (m && typeof b === 'number' && Number.isFinite(b) && b >= 0) balances[m[1]!] = b;
  }
  if (!Object.keys(balances).length) return;
  try { (require('../budget/codex-credit-pace.js') as typeof import('../budget/codex-credit-pace.js')).recordCreditBalances(balances, now, stateDir); }
  catch (e) { try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'credit-pace-record-failed', { error: String(e).slice(0, 160) }, { level: 'warn' }); } catch { /* */ } }
}

/** One 연료관 phase pass. */
export function runFuelPhase(p: FuelPhasePorts): FuelPhaseResult {
  if (remoteHandHqEln()) return { kpi: { value: 'LLM guardian state is owned by HQ', ok: null }, actions: [], plan: null };
  const acts: string[] = [];
  const rows: JournalRow[] = [];
  const loaded = loadLlmAccountPack();
  if (!loaded.pack) return { kpi: { value: 'llm-accounts pack missing/invalid — consumers on legacy config', ok: null }, actions: [], plan: null };
  const now = p.now;
  let { events } = readLlmPolicyEvents(now.getTime());
  const prev = latestState(events);
  let active = foldOverrides(events, prev, now).active;
  // The inputs are read once per pass (the card check and the final plan judge the same world).
  const usage = p.usage(); const maintenance = p.maintenance();
  // Every provider's balance the same way: the codex balances the ports measure ⊕ prepaid balances the usage snapshot carries.
  const credits = { ...prepaidBalances(usage), ...p.credits() };
  // LLM-WINDOW-RESET-EVENT: a window that opened again since the last observation → one `llm.window.reset` each, and the
  // level is re-judged fresh below (the router's next read routes it again). A read failure is never a reset.
  const wr = detectWindowResets(readWindowObs(p.sent), usage, now.getTime(), { recoverMinPct: gp('window_reset_recover_min_pct'), wakeAfterMs: gp('window_reset_wake_after_sec') * 1000, retryMs: gp('window_reset_retry_every_min') * 60_000 });
  const resets = new Set(wr.resets.map(r => r.id)), noLogin = p.noLogin?.();
  for (const [id, o] of Object.entries(wr.next)) { const v = JSON.stringify(o); if (p.sent[`${WINDOW_OBS_MARK}${id}`] !== v) p.mark(`${WINDOW_OBS_MARK}${id}`, v); }
  const approvedNow = (list: typeof active) => list.filter(o => o.by === 'CEO' && o.action.startsWith('mode:')).map(o => o.action.slice('mode:'.length));
  // What the rules want right now, before any card answer is carried out — a «yes» is applied only while its phase is
  // still the pending one (conditions still hold, still needs the CEO); otherwise the card is superseded.
  const before = planFuelPhase({ pack: loaded.pack, revision: loaded.revision, prev, usage, credits, maintenance, noLogin, ceoApproved: approvedNow(active), now, day: p.day, resets });
  // ① carry out a CEO «yes» on a phase card as a CEO mode override (crown evidence = the decision id).
  for (const [k, id] of Object.entries(p.sent)) {
    const m = /^llm-phase-card:([a-z0-9-]+):\d{4}-\d{2}-\d{2}$/u.exec(k);
    if (!m || p.sent[`${k}:done`]) continue;
    const d = p.decided(id);
    if (!d) continue;
    if (d.choice === 'a' && d.human) {
      if (active.some(o => o.by === 'CEO' && o.action === `mode:${m[1]}`)) { p.mark(`${k}:done`, now.toISOString()); continue; }
      if (before.state.pendingPhase !== m[1]) {
        p.mark(`${k}:done`, `superseded ${now.toISOString()}`);
        acts.push(`card-superseded ${m[1]}`);
        rows.push(row(p, 'refused', 'phase-card-superseded', 'llm-accounts', `CEO «a» on ${m[1]} not applied — the rules no longer want it`, `decision ${id} = a · pending now ${before.state.pendingPhase ?? '-'} · phase ${before.state.phase}`, null, null, [id]));
        continue;
      }
      // Done only once the override is written — a failed write is retried on the next pass (the card stays due).
      let r: ReturnType<typeof setOverride>;
      try { r = setOverride({ by: 'CEO', scope: '*', action: `mode:${m[1]}`, why: `CEO approved phase ${m[1]} (decision ${id})`, ref: id, now, ...(p.crownApproves ? { crownApproves: p.crownApproves } : {}) }, p.ledgerPath); }
      catch (e) { r = { error: String(e).slice(0, 160) }; }
      if ('event' in r) {
        p.mark(`${k}:done`, now.toISOString());
        acts.push(`ceo-approved ${m[1]}`); rows.push(row(p, 'acted', 'phase-approved', 'llm-accounts', `CEO mode:${m[1]} override ${r.event.id} until ${r.event.until}`, `decision ${id} = a`, null, m[1]!, [id, r.event.id]));
      } else { acts.push(`ceo-approve-failed ${m[1]}`); rows.push(row(p, 'failed', 'phase-approved', 'llm-accounts', `CEO mode:${m[1]} override not written — retried next pass`, r.error, null, null, [id])); }
    } else {
      p.mark(`${k}:done`, now.toISOString());
      rows.push(row(p, 'refused', 'phase-held', 'llm-accounts', `phase ${m[1]} not entered`, `decision ${id} = ${d.choice}`, null, null, [id]));
    }
  }
  ({ events } = readLlmPolicyEvents(now.getTime()));
  active = foldOverrides(events, prev, now).active;
  const ceoApproved = approvedNow(active);
  // The 연료관 is the credit-balance poller: every pass's balances also feed the credit-pace day ledger
  // (budget/codex-credit-pace · todaySpent), so the rotation's credit-pace line measures what is really spent.
  recordObservedCredits(credits, now, p.paceStateDir);
  // ② evaluate levels and the phase (pure). The pace trend reads the day's llm-state history (each row's `at` = its
  // observation time) — the latest rows carry it, so a 5-minute poll cadence accumulates the full window's samples.
  const priorStates = events.filter((e): e is LlmStateEvent => e.event === 'llm-state').slice(-paceHistoryRows());
  const plan = planFuelPhase({ pack: loaded.pack, revision: loaded.revision, prev, usage, credits, maintenance, noLogin, ceoApproved, now, day: p.day, resets, ...(priorStates.length ? { history: priorStates } : {}) });
  const r = require('../resource-ledger/resource-ledger.js') as typeof import('../resource-ledger/resource-ledger.js');
  const ledger = p.ledgerPath ?? (process.env.RESOURCE_FACTS_LEDGER?.trim() || r.resourceLedgerPath());
  if (p.creditBurn) plan.state.creditSources = p.creditBurn.sources;
  if (p.creditBurn) {
    watchCodexCreditBurn({ now, previous: prev, current: plan.state, pack: loaded.pack, sent: p.sent, mark: p.mark, active, resets, ledger, ports: p.creditBurn });
    if (p.creditBurn.autoPaid) watchAutoPaid({ day: p.day, alertUsd: loaded.pack.autoPaidAlertUsd, hosts: p.creditBurn.autoPaid(p.day), sent: p.sent, mark: p.mark, alert: p.creditBurn.alert });
    const unread = watchSpendUnread({ unread: plan.spendUnread, afterMin: gp('fuel_spend_unread_min'), now, io: p.creditBurn.incident, sent: p.sent, mark: p.mark });
    if (unread) { acts.push(`spend-unread ${unread}`); rows.push(row(p, unread === 'told' ? 'failed' : 'acted', 'spend-unread', plan.spendUnread.join(',') || 'openrouter', unread === 'told' ? 'today\'s paid spend cannot be measured' : 'today\'s paid spend is measured again', 'balance and key spend')); }
    if (p.policyReach) {
      watchPolicyReach({ record: p.policyReach.record(), alertMin: loaded.pack.overrides.reachAlertMin, now, sent: p.sent, mark: p.mark, alert: p.creditBurn.alert });
      p.policyReach.send();
    }
    p.mark('codex-credit-burn-sampled', now.toISOString());   // only a pass that had burn ports sampled the burn
  }
  if (plan.changed) { r.recordLlmPolicyEvent(plan.state, ledger); resetLlmDecisionCache(); acts.push('state'); }
  for (const t of plan.transitions) {
    rows.push(row(p, 'acted', t.kind, t.target, `${t.target} ${t.from} → ${t.to}`, t.why, t.from, t.to));
    acts.push(`${t.kind} ${t.target} ${t.from}→${t.to}`);
  }
  // LLM-WINDOW-RESET-EVENT: the event — journal row (the guardian ledger) ⊕ log row (`elanous logs --grep llm.window.reset`)
  // ⊕ one OP bus line per pass (OP/COS · no telegram — no money decided here).
  for (const w of wr.resets) {
    const lvl = plan.state.levels[w.id]?.level ?? '?';
    rows.push(row(p, 'acted', 'llm.window.reset', w.id, `${w.id} window reset — used ${w.beforeUsedPercent}% → ${w.afterUsedPercent}% · level ${prev?.levels[w.id]?.level ?? '?'} → ${lvl}`,
      w.why === 'reset-time-passed' ? `resetsAt ${w.resetsAt ? new Date(w.resetsAt).toISOString() : '?'} passed and used went down` : `used fell ≥ ${gp('window_reset_recover_min_pct')} pts`,
      `${w.beforeUsedPercent}%`, `${w.afterUsedPercent}%`));
    acts.push(`llm.window.reset ${w.id}`);
    try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'llm.window.reset', { ...w, level: lvl }, { level: 'info' }); } catch { /* */ }
  }
  if (wr.resets.length && p.announce) { try { p.announce(`llm-window-reset:${wr.resets.map(w => `${w.id}@${w.resetsAt ?? now.getTime()}`).join(',')}`, resetLine(wr.resets)); } catch { /* the bus must not break the pulse */ } }
  // ③ guardian auto overrides: credits_deny on every credit balance at/below its floor; cleared when it recovers.
  const mine = active.filter(o => o.by === 'GUARDIAN' && o.action === 'credits_deny' && o.scope.endsWith(':credits'));
  for (const b of plan.floorBreached) {
    if (mine.some(o => o.scope === b.resource)) continue;
    const s = setOverride({ by: 'GUARDIAN', scope: b.resource, action: 'credits_deny', why: b.why, now }, ledger);
    if ('event' in s) { acts.push(`auto-deny ${b.resource}`); rows.push(row(p, 'acted', 'auto-override', b.resource, `credits_deny ${s.event.id} until ${s.event.until}`, b.why, 'credits ON', 'credits OFF', [s.event.id], `eln policy override clear ${s.event.id} --by GUARDIAN --why <text>`)); }
  }
  for (const o of mine) {
    if (plan.floorBreached.some(b => b.resource === o.scope)) continue;
    const c = clearOverride({ by: 'GUARDIAN', id: o.id, why: 'credit balance back above its floor', now }, ledger);
    if ('event' in c) { acts.push(`auto-clear ${o.scope}`); rows.push(row(p, 'acted', 'auto-override-cleared', o.scope, `cleared ${o.id}`, 'credit balance back above its floor', 'credits OFF', 'policy', [o.id])); }
  }
  // ④ a phase that needs the CEO → one money card per phase per day (never automatic).
  if (plan.state.pendingPhase) {
    const key = `llm-phase-card:${plan.state.pendingPhase}:${p.day}`;
    if (!p.sent[key]) {
      const why = plan.transitions.find(t => t.kind === 'pending')?.why ?? 'rules want it';
      const id = p.raise(phaseCard(plan.state.pendingPhase, why, p.day), key);
      if (id) { p.mark(key, id); acts.push(`card ${plan.state.pendingPhase}`); rows.push(row(p, 'acted', 'phase-card', 'llm-accounts', `CEO card ${id} for phase ${plan.state.pendingPhase}`, why, plan.state.phase, plan.state.pendingPhase, [id])); }
      else rows.push(row(p, 'failed', 'phase-card', 'llm-accounts', `could not raise the CEO card for ${plan.state.pendingPhase}`, why));
    }
  }
  // ⑤ conflicts between interventions and stale consumers — journaled once per day each.
  const d = llmAccountDecision('guardian-fuel', now);
  const tz = readJournalPolicy().tz, dayOf = (at: Date) => dayKey(at, tz);
  for (const provider of new Set(prepaidProviders(loaded.pack))) {
    // Every account of it is off: it goes again with the first one that ends. One that a person switched off too ends when that person says.
    const ends = d.accounts.filter(a => a.provider === provider).flatMap(a => a.credits.claims.some(c => !c.value && !!c.overrideId && c.layer !== 'GUARDIAN') ? [] : paidBackBy({ id: a.id, levels: plan.state.levels, credits: plan.state.credits, budget: a.dailyCreditBudget, paceClears: plan.paceClears[a.id], dwellMs: loaded.pack!.levels.dwellMin * 60_000, now, dayOf }) ?? []);
    const back = ends.length ? new Date(Math.min(...ends.map(Number))) : null;
    const backBy = back && `${dayOf(back) === dayOf(now) ? '' : '내일 '}${new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(back)}`;
    const paid = watchPaidStop({ provider, backBy, rows: d.accounts.filter(a => a.provider === provider), now, sent: p.sent, mark: p.mark, tell: (key, body) => { try { p.announce?.(key, body); } catch { /* the bus must not break the pulse */ } } });
    if (paid) { acts.push(`paid-${paid} ${provider}`); rows.push(row(p, 'acted', 'paid-stop', provider, paid === 'stopped' ? 'paid calls stopped' : 'paid calls go again', 'daily limit · hourly pace · floor', paid === 'stopped' ? 'ON' : 'OFF', paid === 'stopped' ? 'OFF' : 'ON')); }
  }
  for (const c of d.conflicts) {
    const key = `llm-conflict:${c.knob}:${c.scope}:${c.winner}:${c.loser}:${p.day}`;
    if (p.sent[key]) continue;
    p.mark(key, now.toISOString());
    rows.push(row(p, 'refused', 'override-conflict', c.scope, `${c.knob}: ${c.winner} beats ${c.loser}`, 'ranked CEO > safety > OP=RES > GUARDIAN · the loser stays until it expires'));
  }
  const consumers = judgeConsumers(readAppliedReports(), { revision: loaded.revision, changedAtMs: loaded.changedAtMs });
  const stale = consumers.filter(v => v.status === 'stale');
  for (const v of stale) {
    const key = `llm-stale:${v.consumer}:${loaded.revision}`;
    if (p.sent[key]) continue;
    p.mark(key, now.toISOString());
    rows.push(row(p, 'failed', 'stale-consumer', v.consumer, `decides with an old policy revision`, v.why, v.report.revision, loaded.revision));
  }
  const weeklyPacing = evaluateWeeklySubscriptionPacing(usage, capsFromAccountPack(loaded.pack, usage), now, null);
  for (const ex of weeklyPacing.exceptions) {
    const key = `llm-weekly-pacing:${ex.kind}:${ex.target}:${p.day}`;
    if (p.sent[key]) continue;
    p.mark(key, now.toISOString());
    rows.push(row(p, ex.kind === 'mix-invalid' ? 'failed' : 'acted', 'weekly-pacing', ex.target, `${ex.kind}: ${ex.detail}`, 'weekly subscription pacing mix & exception check'));
  }
  if (rows.length) { try { p.journal(rows); } catch { /* the journal must not break the pulse */ } }
  if (plan.noFact.length) { try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'no-usage-fact', { accounts: plan.noFact }, { level: 'warn' }); } catch { /* */ } }
  const l3 = Object.entries(plan.state.levels).filter(([, v]) => v.level !== 'L0').map(([k, v]) => `${k} ${v.level}`);
  return {
    kpi: { value: `phase ${d.phase.value}${plan.state.pendingPhase ? ` (⏳ ${plan.state.pendingPhase})` : ''} · ${l3.join(' · ') || 'all L0'} · overrides ${d.overrides.active.length}${
      plan.windowOrder?.length ? ` · 남은 창 ${plan.windowOrder.map(w => `${w.brain} ${w.remainingPercent ?? '?'}%`).join(' > ')}` : ''}${plan.noFact.length ? ` · no fact ${plan.noFact.join(',')} (holds last known)` : ''}${plan.spendUnread.length ? ` · 못 잼 ${plan.spendUnread.join(',')}` : ''}${stale.length ? ` · stale consumers ${stale.map(s => s.consumer).join(',')}` : ''}`,
      ok: stale.length === 0 && !plan.state.pendingPhase },
    actions: acts, plan, weeklyPacing, ...(wr.resets.length ? { resets: wr.resets } : {}),
  };
}

/** Cheap probe for the pulse body (no writes): would a 연료관 pass change anything a consumer reads? */
export function fuelPhaseDue(p: Pick<FuelPhasePorts, 'now' | 'day' | 'usage' | 'credits' | 'maintenance' | 'sent' | 'decided'> & Partial<Pick<FuelPhasePorts, 'creditBurn'>>,
  opts: { readonly creditBurn?: boolean } = {}): boolean {
  if (remoteHandHqEln()) return false;
  try {
    const loaded = loadLlmAccountPack();
    if (!loaded.pack) return false;
    const { events } = readLlmPolicyEvents(p.now.getTime());
    const prev = latestState(events);
    const active = foldOverrides(events, prev, p.now).active;
    const ceoApproved = active.filter(o => o.by === 'CEO' && o.action.startsWith('mode:')).map(o => o.action.slice('mode:'.length));
    const priorStates = events.filter((e): e is LlmStateEvent => e.event === 'llm-state').slice(-paceHistoryRows());
    const plan = planFuelPhase({ pack: loaded.pack, revision: loaded.revision, prev, usage: p.usage(), credits: p.credits(), maintenance: p.maintenance(), ceoApproved, now: p.now, day: p.day,
      ...(priorStates.length ? { history: priorStates } : {}) });
    const mine = active.filter(o => o.by === 'GUARDIAN' && o.action === 'credits_deny');
    const overrideDue = plan.floorBreached.some(b => !mine.some(o => o.scope === b.resource)) || mine.some(o => !plan.floorBreached.some(b => b.resource === o.scope));
    // An open card makes the 연료관 due only once it is ANSWERED (the probe reads the answer; an unanswered card costs
    // no pass per tick).
    const cardDue = Object.entries(p.sent).some(([k, id]) => /^llm-phase-card:[a-z0-9-]+:\d{4}-\d{2}-\d{2}$/u.test(k) && !p.sent[`${k}:done`] && !!p.decided(id))
      // a pending phase whose card is not raised yet (a raise failed) is due until it is
      || (!!plan.state.pendingPhase && !p.sent[`llm-phase-card:${plan.state.pendingPhase}:${p.day}`]);
    return plan.changed || overrideDue || cardDue || (opts.creditBurn !== false && creditBurnDue(p));
  } catch (e) {
    // GUARDIAN-STATE-STALE-CREDITS: a probe that throws is DUE, not «nothing to do» — the pass runs (throttled by
    // event_respawn_min), fails where the KPI and the stall watch see it, and the error is a log row (12-02: a swallowed
    // throw here froze the llm-state for 5 h with the fuel KPI green).
    try { (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('guardian.fuel', 'phase-probe-failed', { error: String(e).slice(0, 200) }, { level: 'error' }); } catch { /* */ }
    return true;
  }
}

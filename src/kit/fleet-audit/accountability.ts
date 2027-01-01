// kit/fleet-audit/accountability — SUP-AUDIT-KPI-REPLACE (0.4.12 P0 · 주인 OP · RCA seat-state/OP/COORDINATOR-ELAN-RCA-1211.md A3).
//
// S: the audit verdict saw two faults («틱 정지» · «거짓 초록») and «보기만 함» needed ZERO acts, so a busy agent with a red KPI was
//    «정상»: DSP breach 46h with 396 acts · REVIEW-LOOP 255h · BRD 42h. The score paid for lessons and for any act.
// C: five honest facts were on disk and none reached the verdict — OP proxying the owner («대행» mails) · primary KPI breach age ·
//    acts that change nothing (the same act on the same target again and again) · the trigger not running (stale-skipped windows) ·
//    OP's prescriptions past their deadline with no answer (COS «미회신»).
// A: pure readers from rows the caller hands in (mail rows · journal rows · fire rows · overdue asks) → `AccountabilityFacts`, and the
//    policy parser for graphs/policies/sup-audit-kpi.yaml. kit/fleet-audit judgeFleet turns the facts into «아픔» · «저하» flags.
//
// 세 얼굴: 관측 = the rows the live port reads (msg store · the agent's journal · graph_trigger_fires · overdueAsks) — a source that
//          cannot be read is null («모름»), never 0 / 판단 근거 = sup-audit-kpi.yaml (every number and list) / 수복과 인계 = the
//          existing fleet ladder (owner card → ✋ L0) now climbs for «아픔» too (kit/fleet-audit episodeOf).
import type { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export const SUP_AUDIT_KPI_POLICY = join(resolve(import.meta.dir, '../../..'), 'graphs', 'policies', 'sup-audit-kpi.yaml');

export interface AcctPolicy {
  readonly opProxy: { readonly senders: readonly string[]; readonly marker: string; readonly windowH: number; readonly degradedAt: number; readonly sickAt: number };
  readonly primaryBreach: { readonly sickAfterMin: number };
  readonly actionEffect: { readonly repeatSamePair: number; readonly minActs: number; readonly degradedBelow: number };
  readonly tickRun: { readonly ranStatuses: readonly string[]; readonly minWindows: number; readonly degradedBelow: number };
  readonly prescriptionOverdue: { readonly degradedAt: number };
  readonly unansweredMail: { readonly windowH: number; readonly degradedAt: number; readonly sickAt: number };
  readonly prescriptionsUnconsumed: { readonly degradedAt: number };
  readonly outcomeRaiseFailure: { readonly ledger: string };
  readonly effectRepair: { readonly rounds: number; readonly dailyLimit: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const sec = (doc: Record<string, unknown>, k: string): Record<string, unknown> => { const v = doc[k]; if (!isObj(v)) throw new Error(`sup-audit-kpi: ${k} required`); return v; };
const num = (o: Record<string, unknown>, k: string, where: string): number => { const v = o[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`sup-audit-kpi: ${where}.${k} must be a positive number`); return v; };
const txt = (o: Record<string, unknown>, k: string, where: string): string => { const v = o[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`sup-audit-kpi: ${where}.${k} required`); return v.trim(); };
const list = (o: Record<string, unknown>, k: string, where: string): string[] => {
  const v = o[k]; if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x.trim())) throw new Error(`sup-audit-kpi: ${where}.${k} must be a non-empty string list`);
  return (v as string[]).map(x => x.trim());
};

/** Parse sup-audit-kpi.yaml — every field required (fail-closed: a missing number is an error, never a default). */
export function parseAcctPolicy(doc: unknown): AcctPolicy {
  if (!isObj(doc)) throw new Error('sup-audit-kpi: not a mapping');
  const op = sec(doc, 'op_proxy'); const pb = sec(doc, 'primary_breach'); const ae = sec(doc, 'action_effect'); const tr = sec(doc, 'tick_run');
  const po = sec(doc, 'prescription_overdue'); const rf = sec(doc, 'outcome_raise_failure');
  const um = sec(doc, 'unanswered_mail');
  const pu = sec(doc, 'prescriptions_unconsumed');
  const er = sec(doc, 'effect_repair');
  const rounds = num(er, 'rounds', 'effect_repair'); const dailyLimit = num(er, 'daily_limit', 'effect_repair');
  if (!Number.isInteger(rounds) || !Number.isInteger(dailyLimit)) throw new Error('sup-audit-kpi: effect_repair limits must be integers');
  const mailDegraded = num(um, 'degraded_at', 'unanswered_mail');
  const mailSick = num(um, 'sick_at', 'unanswered_mail');
  if (mailSick < mailDegraded) throw new Error('sup-audit-kpi: unanswered_mail.sick_at must be ≥ degraded_at');
  const degradedAt = num(op, 'degraded_at', 'op_proxy'); const sickAt = num(op, 'sick_at', 'op_proxy');
  if (sickAt < degradedAt) throw new Error('sup-audit-kpi: op_proxy.sick_at must be ≥ degraded_at');
  const pct = (o: Record<string, unknown>, k: string, where: string) => { const n = num(o, k, where); if (n > 100) throw new Error(`sup-audit-kpi: ${where}.${k} is a percent (≤ 100)`); return n / 100; };
  return {
    opProxy: { senders: list(op, 'senders', 'op_proxy').map(s => s.toUpperCase()), marker: txt(op, 'marker', 'op_proxy'), windowH: num(op, 'window_h', 'op_proxy'), degradedAt, sickAt },
    primaryBreach: { sickAfterMin: num(pb, 'sick_after_min', 'primary_breach') },
    actionEffect: { repeatSamePair: num(ae, 'repeat_same_pair', 'action_effect'), minActs: num(ae, 'min_acts', 'action_effect'), degradedBelow: pct(ae, 'degraded_below_pct', 'action_effect') },
    tickRun: { ranStatuses: list(tr, 'ran_statuses', 'tick_run'), minWindows: num(tr, 'min_windows', 'tick_run'), degradedBelow: pct(tr, 'degraded_below_pct', 'tick_run') },
    prescriptionOverdue: { degradedAt: num(po, 'degraded_at', 'prescription_overdue') },
    unansweredMail: { windowH: num(um, 'window_h', 'unanswered_mail'), degradedAt: mailDegraded, sickAt: mailSick },
    prescriptionsUnconsumed: { degradedAt: num(pu, 'degraded_at', 'prescriptions_unconsumed') },
    outcomeRaiseFailure: { ledger: txt(rf, 'ledger', 'outcome_raise_failure') },
    effectRepair: { rounds, dailyLimit },
  };
}

/** The shipped policy · null + error when unreadable (the auditor says so in its facts and judges the old way). */
export function readAcctPolicy(file: string = SUP_AUDIT_KPI_POLICY): { policy: AcctPolicy | null; error: string | null } {
  try { return { policy: parseAcctPolicy(parse(readFileSync(file, 'utf8'))), error: null }; }
  catch (e) { return { policy: null, error: e instanceof Error ? e.message : String(e) }; }
}

// ── facts (null = the source could not be read · «모름») ─────────────────────────────────────────────────────────────
export interface AccountabilityFacts {
  /** OP proxy mails naming this agent's address inside op_proxy.window_h. */
  readonly opProxy: number | null;
  /** Acts that were not a repeat of the same (action, target) ≥ repeat_same_pair times ÷ acts · null under min_acts. */
  readonly effectRatio: number | null;
  /** Its trigger's ran windows ÷ due windows · null under min_windows or no trigger. */
  readonly tickRun: number | null;
  /** OP asks to this agent's address past their deadline with no reply (COS «미회신» query). */
  readonly overdue: number | null;
  readonly unansweredMail?: number | null;
  readonly prescriptionsUnconsumed?: number | null;
}
export const UNKNOWN_FACTS: AccountabilityFacts = { opProxy: null, effectRatio: null, tickRun: null, overdue: null, unansweredMail: null, prescriptionsUnconsumed: null };

/** Count open direct inbound reply obligations in the policy window, grouped by owning address.
 * `minimumAgeH` is the live auditor's response grace; the standalone reader keeps its full policy window by default. */
export function unansweredMailByRecipient(db: Database, now: Date, p: AcctPolicy, minimumAgeH = 0): Map<string, number> {
  const cutoff = new Date(now.getTime() - p.unansweredMail.windowH * 3_600_000).toISOString();
  const matureAt = new Date(now.getTime() - minimumAgeH * 3_600_000).toISOString();
  const rows = db.query<{ recipient: string; n: number }, [string, string, string, string]>(`SELECT UPPER(m.recipient) AS recipient, COUNT(*) AS n
    FROM msg_messages m
    WHERE m.created_at >= ? AND m.created_at <= ? AND m.created_at <= ? AND (m.expires_at IS NULL OR m.expires_at > ?)
      AND m.recipient <> 'ALL' AND m.recipient NOT LIKE 'group:%' AND m.sender <> m.recipient
      AND COALESCE(m.kind, '') <> 'info' AND COALESCE(m.intent, '') <> 'info'
      AND (m.needs_ack = 1 OR (m.needs_ack IS NULL AND COALESCE(m.intent, m.kind) IN ('request', 'decision', 'ask', 'question')))
      AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.reply_to = m.id AND r.sender = m.recipient AND r.recipient = m.sender)
    GROUP BY UPPER(m.recipient)`).all(cutoff, now.toISOString(), matureAt, now.toISOString());
  return new Map(rows.map(r => [r.recipient, r.n]));
}

const mentions = (body: string, addr: string): boolean => new RegExp(`(^|[^A-Za-z0-9_-])${addr.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}([^A-Za-z0-9_-]|$)`, 'u').test(body);

/** OP proxy count for `address` from mail rows already filtered to the window. A row counts when its sender is a proxy sender, the
 *  body carries the marker and names the agent's address (word-bounded, case-sensitive — addresses are upper-case). */
export function opProxyCount(rows: readonly { readonly sender: string; readonly body: string }[], address: string, p: AcctPolicy): number {
  const senders = new Set(p.opProxy.senders); const addr = address.toUpperCase();
  return rows.filter(r => senders.has(r.sender.toUpperCase()) && r.body.includes(p.opProxy.marker) && mentions(r.body, addr)).length;
}

/** Effect ratio from the window's journal rows: an `acted` row whose (action, target) pair was acted ≥ repeat_same_pair times in the
 *  window is a no-effect repeat (had it worked, it would not be needed again). */
export function effectRatio(rows: readonly { readonly status: string; readonly action: string; readonly target: string; readonly verification?: string | null }[], p: AcctPolicy): number | null {
  // A readback journals a second row, not a second action. Keep it in the journal,
  // but do not turn a verified action into a spurious repeated-action finding.
  const acted = rows.filter(r => r.status === 'acted' && r.verification == null);
  if (acted.length < p.actionEffect.minActs) return null;
  const n = new Map<string, number>();
  for (const r of acted) { const k = `${r.action}\u0000${r.target}`; n.set(k, (n.get(k) ?? 0) + 1); }
  const repeats = acted.filter(r => (n.get(`${r.action}\u0000${r.target}`) ?? 0) >= p.actionEffect.repeatSamePair).length;
  return (acted.length - repeats) / acted.length;
}

/** Tick run ratio from its trigger's fire rows in the window (one row per due window). */
export function tickRunRatio(statuses: readonly string[], p: AcctPolicy): number | null {
  if (statuses.length < p.tickRun.minWindows) return null;
  const ran = new Set(p.tickRun.ranStatuses);
  return statuses.filter(s => ran.has(s)).length / statuses.length;
}

export type AcctFact = keyof AccountabilityFacts | 'kpiBreach';
export const ACCT_FACTS: readonly (keyof AccountabilityFacts)[] = ['opProxy', 'effectRatio', 'tickRun', 'overdue', 'unansweredMail', 'prescriptionsUnconsumed'];
const FACT_KO: Readonly<Record<AcctFact, string>> = { opProxy: 'OP 대행', effectRatio: '행동 효과', tickRun: '틱 실행', overdue: '처방 기한', unansweredMail: '미답 우편', prescriptionsUnconsumed: '소비자 없는 처방', kpiBreach: 'KPI 위반 여부·지속' };
export const factKo = (k: AcctFact): string => FACT_KO[k];
export type AcctFlag = 'breach-long' | 'op-proxy' | 'low-effect' | 'tick-starved' | 'prescription-overdue' | 'unanswered-mail' | 'prescriptions-unconsumed';
export type Health = 'ok' | 'unknown' | 'degraded' | 'sick';

/** The accountability flags of one agent ⊕ its health. «아픔» = breach past sick_after_min (activity does not matter) or OP proxy ≥
 *  sick_at · «저하» = any other flag. */
/** `kpiBreachMin` = minutes in breach (0 = not in breach) · null = the breach state or its start could not be read («모름»). */
export function acctFlags(f: AccountabilityFacts, kpiBreachMin: number | null, p: AcctPolicy): { flags: AcctFlag[]; health: Health; unmeasured: AcctFact[] } {
  const flags: AcctFlag[] = [];
  const long = kpiBreachMin !== null && kpiBreachMin >= p.primaryBreach.sickAfterMin;
  if (long) flags.push('breach-long');
  if (f.opProxy !== null && f.opProxy >= p.opProxy.degradedAt) flags.push('op-proxy');
  if (f.effectRatio !== null && f.effectRatio < p.actionEffect.degradedBelow) flags.push('low-effect');
  if (f.tickRun !== null && f.tickRun < p.tickRun.degradedBelow) flags.push('tick-starved');
  if (f.overdue !== null && f.overdue >= p.prescriptionOverdue.degradedAt) flags.push('prescription-overdue');
  const mail = f.unansweredMail ?? 0;
  const unconsumed = f.prescriptionsUnconsumed ?? 0;
  if (mail >= p.unansweredMail.degradedAt) flags.push('unanswered-mail');
  if (unconsumed >= p.prescriptionsUnconsumed.degradedAt) flags.push('prescriptions-unconsumed');
  const sick = mail >= p.unansweredMail.sickAt || long || (f.opProxy !== null && f.opProxy >= p.opProxy.sickAt);
  // a fact that could not be read is «모름» — kept and shown, never read as a pass (Terra #45351 r1)
  const unmeasured: AcctFact[] = [...(kpiBreachMin === null ? ['kpiBreach' as const] : []), ...ACCT_FACTS.filter(k => f[k] == null)];
  // no flag but something unread = «모름», never «정상» (Terra #45351 r2)
  return { flags, health: sick ? 'sick' : flags.length ? 'degraded' : unmeasured.length ? 'unknown' : 'ok', unmeasured };
}

/** Raise-failure rows (outcome-incident refused) inside [sinceMs, untilMs) from the ledger text — malformed lines skipped. */
export function raiseFailures(text: string, sinceMs: number, untilMs: number): { n: number; last: string | null } {
  let n = 0; let last: string | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line) as { at?: string; incident?: string; error?: string }; const t = Date.parse(r.at ?? ''); if (t >= sinceMs && t < untilMs) { n++; last = `${r.incident ?? '?'}: ${r.error ?? '?'}`; } } catch { /* skip */ }
  }
  return { n, last };
}

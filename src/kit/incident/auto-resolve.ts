// kit/incident auto-resolve — INCIDENT-CASE-RESOLVE-VERB (0.4.12 P0 · 12-11 coordinator RCA lever 3).
//
// S: the incident ledger had a close verb (`eln case resolve`) but nobody called it — 413 open incidents on 12-11 (190
//    supply-hole · 79 readback · 27 vm-roster-warn …), many whose cause was already gone (a deleted spot VM · a KPI back in
//    range · the same action confirmed later). Every open incident is a clock that climbs to OP and the CEO card.
// C: the facts that close them already exist (host registry · agent state.json · readbacks ledger); what was missing is one
//    shared rule table that maps an incident key to the fact that ends it.
// Q: how does a tick close what is no longer true, without ever closing on a guess?
// A: rules in policy.yaml `auto_resolve:` (regex with the subject in group 1 → one of three fact kinds). A fact reader answers
//    true (cause gone) · false (still there) · null (cannot tell) — only true resolves. Pure: no I/O here; the live readers are
//    in live.ts (liveAutoResolveFacts) and the sweep (index.ts autoResolveSweep) runs before every tick climbs.
//
// 세 얼굴: 관측 = host registry (`eln host list --all`) · loop-agents/<id>/state.json kpiOk · incidents/readbacks.jsonl /
//          판단 근거 = policy.yaml auto_resolve rules ⊕ max_per_sweep / 수복과 인계 = a resolved row by `incident:auto-resolve`
//          with the rule and fact in its why · everything unknown stays open on its ladder.

/** host-gone: the world ledger retired the host (an absent / unreadable row is unknown, never gone) · kpi-ok: a tick after the fault was last seen
 *  measured the agent's KPI in range · readback-met: a later readback of the same action · target was confirmed · pr-closed: an open-PR list read
 *  after the fault was last seen has no such PR · loop-ticked: the loop finished a tick after the fault was last seen · quiet: every detector of it
 *  is ticking and finished min_ticks since, with no silence longer than max_gap_hours inside the last quiet_hours, and none reported it for that
 *  long (a detector that stopped for a while was silent about the fault too: unknown). */
export type AutoResolveFact = 'host-gone' | 'kpi-ok' | 'readback-met' | 'pr-closed' | 'loop-ticked' | 'quiet';
const FACTS: readonly AutoResolveFact[] = ['host-gone', 'kpi-ok', 'readback-met', 'pr-closed', 'loop-ticked', 'quiet'];

/** `stripPrefix`: a cloud VM name that carries a fleet prefix in front of the registry host (declared in policy, never in code). */
export interface AutoResolveRule { readonly id: string; readonly fact: AutoResolveFact; readonly re: RegExp; readonly stripPrefix?: string; readonly quietHours?: number; readonly minTicks?: number; readonly maxGapHours?: number }
export interface AutoResolvePolicy { readonly maxPerSweep: number; readonly rules: readonly AutoResolveRule[] }

/** An open incident as the ledger has it now: when a detector last reported it, and which detectors did. */
export interface OpenIncident { readonly key: string; readonly seenAt: number; readonly by: readonly string[] }
/** Readers: true = the cause is gone · false = it still holds · null = unknown (never resolves). A reading made before the fault was
 *  last seen says nothing about it: readers that can be stale take `seenAt`. */
export interface AutoResolveFacts {
  hostGone(host: string): boolean | null;
  kpiOk(agent: string, seenAt: number): boolean | null;
  stageRowsOk?(agent: string, seenAt: number): boolean | null;
  readbackMet(readbackId: string): boolean | null;
  prClosed?(pr: number, seenAt: number): boolean | null;
  loopTicked?(agent: string, seenAt: number): boolean | null;
  quietFor?(incident: OpenIncident, hours: number, minTicks: number, maxGapHours: number): boolean | null;
}
/** `seenAt`: the last report the decision knew. The write checks it again. */
export interface AutoResolveStep { readonly key: string; readonly rule: string; readonly why: string; readonly seenAt: number }

/** Parse `auto_resolve:` — absent = no sweep (null) · present = every field required. */
export function parseAutoResolve(v: unknown): { policy: AutoResolvePolicy | null; error: string | null } {
  if (v === undefined || v === null) return { policy: null, error: null };
  const y = v as Record<string, unknown>;
  const max = y.max_per_sweep;
  if (typeof max !== 'number' || !Number.isInteger(max) || max <= 0) return { policy: null, error: 'auto_resolve.max_per_sweep must be a positive integer' };
  if (!Array.isArray(y.rules) || !y.rules.length) return { policy: null, error: 'auto_resolve.rules[] required' };
  const rules: AutoResolveRule[] = [];
  for (const r of y.rules as Record<string, unknown>[]) {
    const id = typeof r?.id === 'string' ? r.id.trim() : ''; const fact = r?.fact as AutoResolveFact; const m = typeof r?.match === 'string' ? r.match : '';
    if (!id || !FACTS.includes(fact) || !m) return { policy: null, error: `auto_resolve.rules[] needs id · fact (${FACTS.join('|')}) · match` };
    let re: RegExp;
    try { re = new RegExp(m, 'u'); } catch { return { policy: null, error: `auto_resolve rule ${id}: match is not a regex` }; }
    const sp = r?.strip_prefix;
    if (sp !== undefined && (typeof sp !== 'string' || !sp)) return { policy: null, error: `auto_resolve rule ${id}: strip_prefix must be a non-empty string` };
    const quiet = r?.quiet_hours;
    if (fact === 'quiet' && !(typeof quiet === 'number' && quiet > 0)) return { policy: null, error: `auto_resolve rule ${id}: quiet_hours must be a positive number` };
    const ticks = r?.min_ticks;
    if (fact === 'quiet' && !(typeof ticks === 'number' && Number.isInteger(ticks) && ticks > 0)) return { policy: null, error: `auto_resolve rule ${id}: min_ticks must be a positive integer` };
    const gap = r?.max_gap_hours;
    if (fact === 'quiet' && !(typeof gap === 'number' && gap > 0 && gap < (quiet as number))) return { policy: null, error: `auto_resolve rule ${id}: max_gap_hours must be a positive number below quiet_hours` };
    rules.push({ id, fact, re, ...(sp ? { stripPrefix: sp } : {}), ...(typeof quiet === 'number' ? { quietHours: quiet } : {}), ...(typeof ticks === 'number' ? { minTicks: ticks } : {}), ...(typeof gap === 'number' ? { maxGapHours: gap } : {}) });
  }
  return { policy: { maxPerSweep: max, rules }, error: null };
}

const FACT_KO: Readonly<Record<AutoResolveFact, (s: string) => string>> = {
  'host-gone': s => `host ${s} retired in the world host registry`,
  'kpi-ok': s => `${s} KPI back in range`,
  'readback-met': s => `a later readback of ${s.split(':').slice(0, 2).join(' → ')} was confirmed`,
  'pr-closed': s => `PR #${s} is closed`,
  'loop-ticked': s => `${s} finished a tick after the fault was last seen`,
  'quiet': s => `${s} was not detected again for the whole quiet window by detectors that kept ticking`,
};

/** Pure: which open incidents to resolve now (the first rule that matches a key decides · ≤ maxPerSweep · input order). */
export function autoResolvePlan(open: readonly OpenIncident[], p: AutoResolvePolicy, facts: AutoResolveFacts): AutoResolveStep[] {
  const out: AutoResolveStep[] = [];
  for (const inc of open) {
    const { key, seenAt } = inc;
    if (out.length >= p.maxPerSweep) break;
    const rule = p.rules.find(r => r.re.test(key));
    const subject = rule ? rule.re.exec(key)?.[1] : undefined;
    if (!rule || !subject) continue;
    let gone: boolean | null;
    try {
      if (rule.fact === 'host-gone') {
        gone = facts.hostGone(subject);
        if (gone !== true && rule.stripPrefix && subject.startsWith(rule.stripPrefix)) gone = facts.hostGone(subject.slice(rule.stripPrefix.length));
      } else if (rule.fact === 'pr-closed') gone = facts.prClosed?.(Number(subject), seenAt) ?? null;
      else if (rule.fact === 'loop-ticked') gone = facts.loopTicked?.(subject, seenAt) ?? null;
      else if (rule.fact === 'quiet') gone = facts.quietFor?.(inc, rule.quietHours!, rule.minTicks!, rule.maxGapHours!) ?? null;
      else if (rule.fact === 'kpi-ok' && key.split(':').at(-1)?.split('+').includes('contract-breach')) {
        const causes = key.split(':').at(-1)!.split('+');
        const stageOk = facts.stageRowsOk?.(subject, seenAt) ?? null;
        gone = stageOk === true && causes.every(c => c === 'contract-breach') ? true
          : stageOk === true ? facts.kpiOk(subject, seenAt) : stageOk;
      } else gone = rule.fact === 'kpi-ok' ? facts.kpiOk(subject, seenAt) : facts.readbackMet(subject);
    } catch { gone = null; }
    if (gone !== true) continue;
    out.push({ key, seenAt, rule: rule.id, why: `auto-resolve ${rule.id}: ${FACT_KO[rule.fact](subject)}` });
  }
  return out;
}

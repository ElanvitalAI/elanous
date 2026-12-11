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

/** host-gone: the world ledger retired the host (an absent / unreadable row is unknown, never gone) · kpi-ok: the agent's KPI is in range now ·
 *  readback-met: a later readback of the same action · target was confirmed. */
export type AutoResolveFact = 'host-gone' | 'kpi-ok' | 'readback-met';
const FACTS: readonly AutoResolveFact[] = ['host-gone', 'kpi-ok', 'readback-met'];

/** `stripPrefix`: a cloud VM name that carries a fleet prefix in front of the registry host (declared in policy, never in code). */
export interface AutoResolveRule { readonly id: string; readonly fact: AutoResolveFact; readonly re: RegExp; readonly stripPrefix?: string }
export interface AutoResolvePolicy { readonly maxPerSweep: number; readonly rules: readonly AutoResolveRule[] }

/** Readers: true = the cause is gone · false = it still holds · null = unknown (never resolves). */
export interface AutoResolveFacts {
  hostGone(host: string): boolean | null;
  kpiOk(agent: string): boolean | null;
  readbackMet(readbackId: string): boolean | null;
}
export interface AutoResolveStep { readonly key: string; readonly rule: string; readonly why: string }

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
    rules.push({ id, fact, re, ...(sp ? { stripPrefix: sp } : {}) });
  }
  return { policy: { maxPerSweep: max, rules }, error: null };
}

const FACT_KO: Readonly<Record<AutoResolveFact, (s: string) => string>> = {
  'host-gone': s => `host ${s} retired in the world host registry`,
  'kpi-ok': s => `${s} KPI back in range`,
  'readback-met': s => `a later readback of ${s.split(':').slice(0, 2).join(' → ')} was confirmed`,
};

/** Pure: which open keys to resolve now (the first rule that matches a key decides · ≤ maxPerSweep · input order). */
export function autoResolvePlan(openKeys: readonly string[], p: AutoResolvePolicy, facts: AutoResolveFacts): AutoResolveStep[] {
  const out: AutoResolveStep[] = [];
  for (const key of openKeys) {
    if (out.length >= p.maxPerSweep) break;
    const rule = p.rules.find(r => r.re.test(key));
    const subject = rule ? rule.re.exec(key)?.[1] : undefined;
    if (!rule || !subject) continue;
    let gone: boolean | null;
    try {
      if (rule.fact === 'host-gone') {
        gone = facts.hostGone(subject);
        if (gone !== true && rule.stripPrefix && subject.startsWith(rule.stripPrefix)) gone = facts.hostGone(subject.slice(rule.stripPrefix.length));
      } else gone = rule.fact === 'kpi-ok' ? facts.kpiOk(subject) : facts.readbackMet(subject);
    } catch { gone = null; }
    if (gone !== true) continue;
    out.push({ key, rule: rule.id, why: `auto-resolve ${rule.id}: ${FACT_KO[rule.fact](subject)}` });
  }
  return out;
}

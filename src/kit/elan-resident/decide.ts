import { tickTimeoutMs } from '../tick-clock/index.js';
// kit/elan-resident/decide — decision points ask Jev, rules are fences and the fallback (ELAN-INTELLIGENCE-CONTRACT (b)).
//
// S: 12-03 three dull calls sat on fixed rules at a decision point: DSP's WIP-1 refused a new cell while the lease holder hand was
//    erroring · TRAIN-MANAGER closed GREEN PRs on «same cell» · the autopilot card offered only keep/off for a 2 h auth loop.
// C: each rule was a fine default and a bad judge; nothing asked «which of these fits this case».
// Q: how does a decision point get a judged closed choice, keep fixed rules only where a mistake is unaffordable, and keep
//    working when the judge is away?
// A: {@link elanDecide}: a site row in graphs/policies/jev-sites.yaml (`elan.*` · question text · threshold · timeout) ⊕ the
//    caller's closed choices. Order: ① fences — a choice tagged with a fenced class (destructive · paid · security — the YAML
//    `fences`) is never auto-picked; none left → the fence answer · ② Jev (kit/jev-decide) — top choice at p ≥ threshold ·
//    ③ the rule — only when Jev is unavailable (any jev-decide failure) or below threshold. Every call returns which path
//    decided (fence · jev · rule-fallback) and why — the receipt the contract and the sims read.
//
// 세 얼굴: 관측 = the `jev.decide` line (kit/jev-decide) ⊕ the decision receipt (`record` port) / 판단 근거 = Jev probabilities vs the
//   site threshold · fences / 수복과 인계 = rule fallback with the failure reason · a fenced choice goes to `fenceAnswer` (ask a person).
import { jevDecide, jevSite, jevSiteQuestion, jevTopChoice, readJevSites, type JevDecideDeps, type JevSitesTable } from '../jev-decide/index.js';

/** Classes a fixed rule keeps (never auto): a choice carrying one of these is fenced. */
export const ELAN_FENCE_CLASSES = ['destructive', 'paid', 'security'] as const;
export type ElanFenceClass = typeof ELAN_FENCE_CLASSES[number];

export interface ElanDecisionInput {
  /** jev-sites.yaml row id (`elan.<agent>.<point>`) — its `pick` choice question is completed with `choices`. */
  readonly site: string;
  /** the closed table: choice word → one-line meaning. */
  readonly choices: Readonly<Record<string, string>>;
  /** choice → its classes (a fenced class makes it never-auto). */
  readonly classes?: Readonly<Record<string, readonly ElanFenceClass[]>>;
  /** what to answer when every acceptable choice is fenced or the rule picked a fenced one (e.g. `ask-human`). */
  readonly fenceAnswer: string;
  /** the fixed rule — the fallback only. */
  rule(): { readonly choice: string; readonly why: string };
  /** the case (redacted by the kit before send). */
  readonly state: unknown;
}
export type ElanDecisionPath = 'fence' | 'jev' | 'rule-fallback';
export interface ElanDecision {
  readonly site: string; readonly choice: string; readonly path: ElanDecisionPath;
  readonly confidence: number | null; readonly why: string;
  /** the choices the fences took off (never auto). */
  readonly fenced: readonly string[];
}
export interface ElanDecideDeps {
  readonly jev?: JevDecideDeps;
  readonly table?: JevSitesTable;
  /** fenced classes (default: all of ELAN_FENCE_CLASSES · the YAML may name fewer, never zero). */
  readonly fences?: readonly ElanFenceClass[];
  record?(d: ElanDecision & { readonly at: string }): void;
  readonly now?: () => Date;
}

export async function elanDecide(input: ElanDecisionInput, deps: ElanDecideDeps = {}): Promise<ElanDecision> {
  const fences = new Set<string>(deps.fences?.length ? deps.fences : ELAN_FENCE_CLASSES);
  const fenced = Object.keys(input.choices).filter(c => (input.classes?.[c] ?? []).some(x => fences.has(x)));
  const open = Object.fromEntries(Object.entries(input.choices).filter(([c]) => !fenced.includes(c)));
  const done = (d: Omit<ElanDecision, 'site' | 'fenced'>): ElanDecision => {
    const out: ElanDecision = { site: input.site, fenced, ...d };
    try { deps.record?.({ ...out, at: (deps.now?.() ?? new Date()).toISOString() }); } catch { /* receipts are observation */ }
    return out;
  };
  const ruleFallback = (why: string): ElanDecision => {
    let r: { choice: string; why: string };
    try { r = input.rule(); } catch (e) { r = { choice: input.fenceAnswer, why: `rule threw ${String(e).slice(0, 80)}` }; }
    if (fenced.includes(r.choice) || !(r.choice in input.choices)) return done({ choice: input.fenceAnswer, path: 'fence', confidence: null, why: `${why} · rule chose ${r.choice} (${fenced.includes(r.choice) ? 'fenced' : 'outside the table'}) → ${input.fenceAnswer}` });
    return done({ choice: r.choice, path: 'rule-fallback', confidence: null, why: `${why} · rule: ${r.why}` });
  };
  if (Object.keys(open).length === 0) return done({ choice: input.fenceAnswer, path: 'fence', confidence: null, why: `every choice fenced (${fenced.join('·')})` });
  if (Object.keys(open).length === 1) return done({ choice: Object.keys(open)[0]!, path: 'fence', confidence: null, why: `only one unfenced choice (fenced ${fenced.join('·') || '-'})` });
  const table = deps.table ?? readJevSites();
  const site = jevSite(input.site, table);
  const q = jevSiteQuestion(site, 'pick', open);
  if (!site.declared || !q) return ruleFallback(`jev site ${input.site} not declared in jev-sites.yaml`);
  const timeoutMs = tickTimeoutMs(site.timeoutMs);
  if (!timeoutMs) return ruleFallback('tick budget exhausted');
  const r = await jevDecide({ site, state: input.state, questions: { pick: q }, timeoutMs }, { ...deps.jev, table });
  if (!r.ok) return ruleFallback(`jev unavailable: ${r.reason}`);
  const top = jevTopChoice(r.response.answers.pick);
  if (!top.word || !(top.word in open)) return ruleFallback(`jev answered outside the table (${top.word ?? 'none'})`);
  if (top.p < site.threshold) return ruleFallback(`jev below threshold: ${top.word} p=${top.p.toFixed(2)} < ${site.threshold}`);
  return done({ choice: top.word, path: 'jev', confidence: top.p, why: `jev ${r.model} ${top.word} p=${top.p.toFixed(2)} ≥ ${site.threshold}` });
}

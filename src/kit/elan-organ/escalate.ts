// kit/elan-organ/escalate — single Elan or organ? (ELAN-ORGAN-ESCALATION-RULE · 대표 12-03 23:39 · 23:41)
//
// S: one task Elan carries a whole dev mission with the harness graph as its body; organs (ELAN-ORGANS) can split work across Elans
//    with a captain who aggregates.
// C: an organ costs coordination (convene · elect · split) and aggregation (merge · consistency checks · conflict resolution), and
//    self-organizing teams often do worse than their best member (arXiv 2602.01011). Nothing decided when to pay that.
// Q: who decides, on what facts, inside which bounds?
// A: the single Elan's captain, with a closed choice (stay-single | form-organ) through the shared decide kit (Jev ·
//    jev-sites.yaml `elan.organ.escalate`). Asked only when a trigger fired AND the measurement justified it
//    (graphs/policies/elan-organ-escalation.yaml `justified:` = the A/B verdict) — otherwise the rule answers stay-single without
//    a call. Jev away = the rule's answer. Every number is in the YAML.
//
// 세 얼굴: 관측 = the returned decision (triggers fired · justified · path jev|rule-fallback|fence) / 판단 근거 = the YAML ⊕ the
//          mission facts (independent parts by hot-file lanes · distinct bodies · failed bodies · wall used) / 수복과 인계 =
//          form-organ → the organ's split (one Elan per part) and the captain's aggregate@1 step.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ElanDecision, ElanDecisionInput } from '../elan-resident/decide.js';
import { hotFileLanes } from '../../worker/fleet-batch.js';

const REPO = resolve(import.meta.dir, '..', '..', '..');
export const escalationPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'elan-organ-escalation.yaml');

export type EscalationTrigger = 'parallel' | 'skills' | 'stall';
export const ESCALATION_TRIGGERS: readonly EscalationTrigger[] = ['parallel', 'skills', 'stall'];
export interface EscalationPolicy {
  readonly default: 'stay-single';
  readonly jevSite: string;
  readonly supervisor: { readonly agent: string; readonly freshMin: number };
  readonly parallelPartsAtLeast: number;
  readonly skillsBodiesAtLeast: number;
  readonly stallFailedAtLeast: number;
  readonly stallWallRatioAtLeast: number;
  readonly maxParts: number;
  readonly justified: Readonly<Record<EscalationTrigger, boolean>>;
  readonly organBetter: { readonly completionDropAtMost: number; readonly hintFreeDropAtMost: number; readonly wallGainAtLeast: number; readonly costIncreaseAtMost: number };
  /** formed ∧ measured better / formed, on the A/B — at least this. */
  readonly rulePrecisionAtLeast: number;
}

export function parseEscalationPolicy(text: string): { policy: EscalationPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let d: Record<string, unknown>;
  try { d = (parseYaml(text) ?? {}) as Record<string, unknown>; } catch (e) { return { policy: null, errors: [`yaml: ${(e as Error).message.split('\n')[0]}`] }; }
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const num = (o: Record<string, unknown>, k: string, where: string): number => {
    const v = o[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
    errors.push(`${where}.${k}: number ≥ 0`); return 0;
  };
  if (d.version !== 1) errors.push('version: 1');
  if (d.default !== 'stay-single') errors.push('default: stay-single (an organ is never the default)');
  const t = obj(d.triggers); const sup = obj(d.supervisor); const just = obj(d.justified); const ob = obj(d.organ_better);
  const justified = Object.fromEntries(ESCALATION_TRIGGERS.map(k => {
    if (typeof just[k] !== 'boolean') errors.push(`justified.${k}: true|false (the A/B verdict)`);
    return [k, just[k] === true];
  })) as Record<EscalationTrigger, boolean>;
  const policy: EscalationPolicy = {
    default: 'stay-single', jevSite: typeof d.jev_site === 'string' ? d.jev_site : (errors.push('jev_site: text'), ''),
    supervisor: { agent: typeof sup.agent === 'string' ? sup.agent : (errors.push('supervisor.agent: text'), ''), freshMin: num(sup, 'fresh_min', 'supervisor') },
    parallelPartsAtLeast: num(obj(t.parallel), 'independent_parts_at_least', 'triggers.parallel'),
    skillsBodiesAtLeast: num(obj(t.skills), 'distinct_bodies_at_least', 'triggers.skills'),
    stallFailedAtLeast: num(obj(t.stall), 'failed_bodies_at_least', 'triggers.stall'),
    stallWallRatioAtLeast: num(obj(t.stall), 'wall_used_ratio_at_least', 'triggers.stall'),
    maxParts: num(obj(d.organ), 'max_parts', 'organ'),
    justified,
    organBetter: { completionDropAtMost: num(ob, 'completion_drop_at_most', 'organ_better'), hintFreeDropAtMost: num(ob, 'hint_free_drop_at_most', 'organ_better'),
      wallGainAtLeast: num(ob, 'wall_gain_at_least', 'organ_better'), costIncreaseAtMost: num(ob, 'cost_increase_at_most', 'organ_better') },
    rulePrecisionAtLeast: num(d, 'rule_precision_at_least', 'policy'),
  };
  return errors.length ? { policy: null, errors } : { policy, errors };
}
export const loadEscalationPolicy = (repo = REPO): { policy: EscalationPolicy | null; errors: string[] } =>
  existsSync(escalationPolicyPath(repo)) ? parseEscalationPolicy(readFileSync(escalationPolicyPath(repo), 'utf8')) : { policy: null, errors: [`no escalation policy at ${escalationPolicyPath(repo)}`] };

/** What the captain knows about the mission (facts only — no world names). */
export interface MissionFacts {
  readonly units: ReadonlyArray<{ readonly id: string; readonly files?: readonly string[]; readonly body?: string }>;
  /** Body runs of the single Elan that ended failed (0 before it starts). */
  readonly failedBodies: number;
  /** Wall used / wall budget of the single Elan (0 before it starts). */
  readonly wallUsedRatio: number;
  /** Units left. */
  readonly left: number;
  /** Capsules the world's host can hold at once (fleet-batch batchSlots — a receptor fact) · absent = not observed (no cap). */
  readonly slots?: number;
}
/** The organ's parts: units sharing a file ride one part (hot-file lanes) — at most `maxParts` (lanes beyond fold into the last). */
export function organParts(units: MissionFacts['units'], maxParts: number): string[][] {
  const lanes = hotFileLanes(units.map(u => ({ id: u.id, goal: u.id, files: u.files ?? [] })));
  const parts = lanes.map(l => [...l.goals]);
  if (maxParts < 1 || parts.length <= maxParts) return parts;
  const head = parts.slice(0, maxParts - 1);
  return [...head, parts.slice(maxParts - 1).flat()];
}
export function firedTriggers(f: MissionFacts, p: EscalationPolicy): { trigger: EscalationTrigger; why: string }[] {
  const out: { trigger: EscalationTrigger; why: string }[] = [];
  const lanes = hotFileLanes(f.units.map(u => ({ id: u.id, goal: u.id, files: u.files ?? [] }))).length;
  // parts that can really run at once: the lanes, capped by the organ's max and the host's RAM slots (A/B: W-low-mem lost to OOM waits)
  const parallel = Math.min(lanes, p.maxParts, f.slots ?? Number.POSITIVE_INFINITY);
  if (parallel >= p.parallelPartsAtLeast) out.push({ trigger: 'parallel', why: `${parallel} parts can run at once (${lanes} independent · slots ${f.slots ?? '-'}) ≥ ${p.parallelPartsAtLeast}` });
  const bodies = new Set(f.units.map(u => u.body ?? 'code')).size;
  if (bodies >= p.skillsBodiesAtLeast) out.push({ trigger: 'skills', why: `${bodies} distinct bodies ≥ ${p.skillsBodiesAtLeast}` });
  if (f.left > 0 && (f.failedBodies >= p.stallFailedAtLeast || f.wallUsedRatio >= p.stallWallRatioAtLeast)) {
    out.push({ trigger: 'stall', why: `stalled: ${f.failedBodies} failed bodies · wall used ${f.wallUsedRatio.toFixed(2)} with ${f.left} left` });
  }
  return out;
}

export interface EscalationDecision {
  readonly choice: 'stay-single' | 'form-organ';
  readonly fired: readonly string[];
  readonly justified: readonly string[];
  readonly path: 'no-trigger' | 'unjustified' | ElanDecision['path'];
  readonly why: string;
  readonly parts: readonly (readonly string[])[];
}

/** The captain's escalation decision. `decide` = the shared decide kit (elanDecide · Jev) — absent = the rule. */
export async function decideEscalation(f: MissionFacts, p: EscalationPolicy, decide?: (i: ElanDecisionInput) => Promise<ElanDecision>): Promise<EscalationDecision> {
  const fired = firedTriggers(f, p);
  const firedNames = fired.map(x => x.trigger);
  const just = fired.filter(x => p.justified[x.trigger]);
  const single = (path: EscalationDecision['path'], why: string): EscalationDecision => ({ choice: 'stay-single', fired: firedNames, justified: just.map(x => x.trigger), path, why, parts: [f.units.map(u => u.id)] });
  if (!fired.length) return single('no-trigger', 'no trigger fired — one Elan carries the mission');
  if (!just.length) return single('unjustified', `fired ${fired.map(x => `${x.trigger} (${x.why})`).join(' · ')} — not justified by the A/B measurement`);
  const parts = organParts(f.units, p.maxParts);
  const ruleChoice = parts.length > 1 ? 'form-organ' : 'stay-single';
  const input: ElanDecisionInput = {
    site: p.jevSite,
    choices: { 'stay-single': 'one Elan keeps the whole mission (no coordination cost)', 'form-organ': `one Elan per independent part (${parts.length} parts) and a captain who merges and cross-checks` },
    fenceAnswer: 'stay-single',
    rule: () => ({ choice: ruleChoice, why: `${just.map(x => x.why).join(' · ')} · justified by the A/B` }),
    state: { triggers: fired.map(x => ({ trigger: x.trigger, why: x.why })), measured: Object.fromEntries(fired.map(x => [x.trigger, p.justified[x.trigger]])), parts: parts.length, units: f.units.length },
  };
  const d = decide ? await decide(input) : { site: input.site, choice: input.rule().choice, path: 'rule-fallback' as const, confidence: null, why: `no decide port · rule: ${input.rule().why}`, fenced: [] };
  const choice = d.choice === 'form-organ' && parts.length > 1 ? 'form-organ' : 'stay-single';
  return { choice, fired: firedNames, justified: just.map(x => x.trigger), path: d.path, why: d.why, parts: choice === 'form-organ' ? parts : [f.units.map(u => u.id)] };
}

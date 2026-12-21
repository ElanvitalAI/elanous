// kit/elan-organ/brain — which brain each task Elan of an organ thinks with (ELAN-ORGAN-LIVE-STARTELAN · 대표 12-04 «each Elan
// chooses its brain via uses.yaml tiers · codex native, claude/agy via ACP — never a raw CLI»).
//
// S: a live organ starts one task Elan per department lane (mice · design · admin · promo). Departments differ: an RFP analysis wants
//    a high grade, a budget sheet is repeat work, a booth image wants a model good at visual briefs.
// C: the brain was the runner's single default — every department thought with the same model, and nothing said which channel reached
//    a subscription (a raw `claude` / `agy` CLI is not a sanctioned path).
// Q: one rule that turns «brain-high» or «claude-acp» into the assignment door's family ⊕ the fleet model ⊕ the channel, with the
//    same grade order the loop voices use, and says why a step was skipped?
// A: `elanBrain(decl, policy, routeOf, families, blocked)` (pure): the declaration (a task member's `brain:` ⊕ its template's) →
//    `agentVoiceSteps` (uses.yaml loop-voice · the one grade table) → the first step whose catalog route provider is a family of
//    graphs/loop-agents/_organs/brains.yaml and whose family is not blocked now. claude/agy exist there only as channel acp.
//
// 세 얼굴: 관측 = the brain on every organ event (member.joined · assign) ⊕ `skipped` reasons / 판단 근거 = uses.yaml grades ⊕
//          catalog.yaml routes ⊕ brains.yaml / 수복과 인계 = a blocked family falls to the grade's next step · nothing fits = a refusal
//          with every step's reason (the door then answers no body and the organ records the missing organ).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { agentVoiceSteps, type LoopVoicePolicy } from '../../loop-agent/role-llm.js';

export const ORGAN_BRAINS_API = 'elanous/elan-organ-brains@1';
export type BrainChannel = 'native' | 'acp';
export interface BrainFamily { readonly family: string; readonly channel: BrainChannel; readonly prefix: string }
/** catalog route provider → door family. */
export type BrainFamilies = Readonly<Record<string, BrainFamily>>;
/** What the LLM catalog says about a route id (null = no such route). */
export type RouteLookup = (id: string) => { readonly provider: string; readonly modelId: string } | null;

export interface ElanBrain {
  /** The declaration that chose it (grade name or route id · null = the policy default steps). */
  readonly declared: string | null;
  readonly routerReason?: string;
  readonly grade: string | null;
  readonly route: string;
  readonly family: string;
  readonly channel: BrainChannel;
  /** The fleet's params.model (`claude:opus` · `agy:gemini-…` · a codex model id). */
  readonly model: string;
  readonly skipped: readonly { readonly route: string; readonly why: string }[];
}

/** Parse brains.yaml (pure). */
export function parseBrainFamilies(text: string): { families: BrainFamilies | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown>;
  try { doc = (parseYaml(text) ?? {}) as Record<string, unknown>; } catch (e) { return { families: null, errors: [`yaml: ${(e as Error).message.split('\n')[0]}`] }; }
  if (doc.apiVersion !== ORGAN_BRAINS_API) errors.push(`apiVersion must be ${ORGAN_BRAINS_API}`);
  const raw = doc.families && typeof doc.families === 'object' ? doc.families as Record<string, unknown> : {};
  const out: Record<string, BrainFamily> = {};
  for (const [provider, v] of Object.entries(raw)) {
    const f = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    if (typeof f.family !== 'string' || !f.family) { errors.push(`families.${provider}.family: required text`); continue; }
    if (f.channel !== 'native' && f.channel !== 'acp') { errors.push(`families.${provider}.channel: native or acp`); continue; }
    out[provider] = { family: f.family, channel: f.channel, prefix: typeof f.prefix === 'string' ? f.prefix : '' };
  }
  if (!Object.keys(out).length) errors.push('families: required map');
  // claude / agy subscriptions are sanctioned only through their ACP adapters (never a raw CLI · uses.yaml review channels)
  for (const p of ['claude', 'agy']) if (out[p] && out[p]!.channel !== 'acp') errors.push(`families.${p}.channel: must be acp (a raw ${p} CLI is not a sanctioned path)`);
  return errors.length ? { families: null, errors } : { families: out, errors };
}

const REPO = resolve(import.meta.dir, '..', '..', '..');
export const organBrainsPath = (repo = REPO): string => join(repo, 'graphs', 'loop-agents', '_organs', 'brains.yaml');
export function loadBrainFamilies(path = organBrainsPath()): BrainFamilies {
  if (!existsSync(path)) throw new Error(`${path}: missing`);
  const r = parseBrainFamilies(readFileSync(path, 'utf8'));
  if (!r.families) throw new Error(`${path}: ${r.errors.join(' · ')}`);
  return r.families;
}

/** Pure: the brain of one task Elan. `decl` = the member's `brain:` (organ.yaml) ⊕ the template's (agent.yaml) — the first set wins. */
/** The brain door's choice over the Elan-eligible steps (kit/brain-door · GUARDIAN-BRAIN-ROUTER): given the steps in grade order,
 *  the route that can think on this host now (rotation · windows · sign-in · failure holds) — or a refusal with every reason. */
export type BrainChooser = (steps: readonly string[]) => { readonly route: string; readonly why: string; readonly skipped: readonly { readonly route: string; readonly why: string }[] }
  | { readonly refused: string; readonly skipped: readonly { readonly route: string; readonly why: string }[] };

export function elanBrain(decl: { readonly member?: string | null; readonly template?: string | null; readonly agent: string },
  policy: LoopVoicePolicy, routeOf: RouteLookup, families: BrainFamilies, blocked: ReadonlySet<string> = new Set(), choose?: BrainChooser): ElanBrain | { readonly refused: string; readonly skipped: readonly { route: string; why: string }[] } {
  const declared = decl.member?.trim() || decl.template?.trim() || null;
  const { grade, steps } = agentVoiceSteps(decl.agent, declared, policy);
  const skipped: { route: string; why: string }[] = [];
  const seen = new Set<string>();
  const eligible: { id: string; family: BrainFamily; modelId: string }[] = [];
  for (const step of steps) {
    const [rawId] = step.replace(/^route:/u, '').split('@');
    const id = (rawId ?? '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const r = routeOf(id);
    if (!r) { skipped.push({ route: id, why: 'not a route of the LLM catalog' }); continue; }
    const f = families[r.provider];
    if (!f) { skipped.push({ route: id, why: `provider ${r.provider} is not an Elan body brain (brains.yaml)` }); continue; }
    if (blocked.has(f.family)) { skipped.push({ route: id, why: `family ${f.family} blocked now` }); continue; }
    if (!choose) return { declared, grade, route: id, family: f.family, channel: f.channel, model: `${f.prefix}${r.modelId}`, skipped };
    eligible.push({ id, family: f, modelId: r.modelId });
  }
  if (choose && eligible.length) {
    const c = choose(eligible.map(e => e.id));
    skipped.push(...c.skipped.filter(s => !s.why.startsWith('ranked after')));
    if ('route' in c) {
      const e = eligible.find(x => x.id === c.route)!;
      return { declared, grade, route: e.id, routerReason: c.why, family: e.family.family, channel: e.family.channel, model: `${e.family.prefix}${e.modelId}`, skipped };
    }
  }
  return { refused: `no brain for ${decl.agent} (${declared ?? 'default steps'}): ${skipped.map(s => `${s.route} — ${s.why}`).join(' · ') || 'no steps'}`, skipped };
}

/** Live route lookup over the LLM catalog (graphs/policies/llm/catalog.yaml). */
export function liveRouteLookup(): RouteLookup {
  const { catalogRoute, loadLlmCatalog } = require('../resource-facts/llm-catalog.js') as typeof import('../resource-facts/llm-catalog.js');
  const catalog = loadLlmCatalog();
  return (id) => { try { const r = catalogRoute(id, catalog); return { provider: r.provider, modelId: r.modelId }; } catch { return null; } };
}

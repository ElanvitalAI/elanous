// kit/onboard-done — SPOT-ONBOARD-ONE-DEFINITION (0.4.12 P0 · RESOURCE-LADDER-RCA-1211 R4).
//
// S: 12-11 every spot the guardian launched was «편입 미완» for days — the spot graph's onboarding (relay brain · no gh · fleet
//    placement OK) called them ready, while the guardian's world-rows door asked for a codex login copy · gh auth · a codex account,
//    host-doctor failed any host without a codex binary and hand-spawn told people to install the codex pin. Three readers, two
//    contradictory definitions — the «install codex on the spot» prescription came from that contradiction.
// C: «onboarded» was not written down once, so each reader invented it.
// Q: what does «onboarded» mean for a relay-brain host vs a permanent host, and who reads it?
// A: one section — graphs/policies/guardian-spot-workers.yaml `onboard.done` — read here and nowhere else. A relay host (the selector
//    `relay_host_when`: preemptible · billing tag) runs its brain through the HQ relay (hq:<backend>), so its `never` list
//    (codex binary · gh auth · codex login mirror) is never required of it. A permanent host keeps today's tools (bun · codex).
//
// 세 얼굴: 관측 = `onboardKindOf()` says relay|permanent and why / 판단 근거 = the policy section / 수복과 인계 = a reader that needs a
//   check consults `requires()` — a missing tool on a relay host that the definition never asks for is not a failure.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { billingTier } from '../resource-facts/spot-fact.js';
import { parse } from 'yaml';

export type OnboardKind = 'relay' | 'permanent';
export interface OnboardSpec { readonly tools: readonly string[]; readonly never: readonly string[] }
export interface OnboardDone {
  readonly lanes?: readonly string[];
  readonly relayHostWhen: { readonly preemptible: boolean; readonly tagsAny: readonly string[] };
  readonly relay: OnboardSpec;
  readonly permanent: OnboardSpec;
}
/** What a reader knows of a host (the resource fact shape — every field optional). */
export interface OnboardHostFact { readonly host: string; readonly preemptible?: boolean; readonly tags?: readonly string[] }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

/** Parse `onboard.done` of the spot-workers policy text. Pure. */
export function parseOnboardDone(text: string): { done: OnboardDone | null; errors: string[] } {
  const errors: string[] = [];
  let j: unknown;
  try { j = parse(text); } catch (e) { return { done: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  const ob = isObj(j) && isObj(j.onboard) ? j.onboard : null;
  const d = ob && isObj(ob.done) ? ob.done : null;
  if (!d) return { done: null, errors: ['onboard.done: section required'] };
  const w = isObj(d.relay_host_when) ? d.relay_host_when : {};
  const spec = (k: string): OnboardSpec => {
    const s = isObj(d[k]) ? d[k] as Record<string, unknown> : null;
    if (!s) { errors.push(`onboard.done.${k}: section required`); return { tools: [], never: [] }; }
    const tools = strs(s.tools); const never = strs(s.never);
    if (!tools.length) errors.push(`onboard.done.${k}.tools: at least one tool`);
    const both = tools.filter(t => never.includes(t));
    if (both.length) errors.push(`onboard.done.${k}: ${both.join('·')} both required and never`);
    return { tools, never };
  };
  const done: OnboardDone = {
    lanes: strs(d.lanes),
    relayHostWhen: { preemptible: w.preemptible === true, tagsAny: strs(w.tags_any) },
    relay: spec('relay'), permanent: spec('permanent'),
  };
  if (!done.relayHostWhen.preemptible && !done.relayHostWhen.tagsAny.length) errors.push('onboard.done.relay_host_when: one selector at least');
  return errors.length ? { done: null, errors } : { done, errors };
}

/** relay | permanent for one host, with the selector that decided it. Pure. */
export function onboardKindOf(h: OnboardHostFact, d: OnboardDone): { kind: OnboardKind; why: string } {
  const w = d.relayHostWhen;
  const tier = billingTier(h.tags);
  if (tier && tier !== 'spot') return { kind: 'permanent', why: tier };
  if (w.preemptible && h.preemptible === true) return { kind: 'relay', why: 'preemptible' };
  const tag = (h.tags ?? []).find(t => w.tagsAny.includes(t));
  if (tag) return { kind: 'relay', why: tag };
  return { kind: 'permanent', why: 'no relay selector matched' };
}

/** The onboarding spec of one host kind. Pure. */
export const onboardSpec = (kind: OnboardKind, d: OnboardDone): OnboardSpec => (kind === 'relay' ? d.relay : d.permanent);

/** Is `item` (a tool · a step) ever asked of this kind? false = never part of onboarding (a missing one is not a failure). Pure. */
export const onboardRequires = (kind: OnboardKind, item: string, d: OnboardDone): boolean => onboardSpec(kind, d).tools.includes(item);
export const onboardNever = (kind: OnboardKind, item: string, d: OnboardDone): boolean => onboardSpec(kind, d).never.includes(item);

/** The shell check a door runs for a spec — every tool on the login PATH (`command -v a && command -v b`). Tool names are policy words
 *  ([a-z0-9._-]); anything else is refused (empty string) so a policy edit can never smuggle a shell word into the door. Pure. */
export function onboardCheckCommand(spec: OnboardSpec): string {
  if (!spec.tools.length || spec.tools.some(t => !/^[a-z0-9][a-z0-9._-]*$/u.test(t))) return '';
  return spec.tools.map(t => `command -v ${t}`).join(' && ');
}

/** The world door vars with `{onboard_check}` filled for spot-onboard from the definition (the door YAML names no tool) · a caller's
 *  value is never trusted over the definition · other actions pass through. null = spot-onboard but no usable definition. Pure. */
export function withOnboardCheck(action: string, vars: Readonly<Record<string, string>>, d: OnboardDone | null): Record<string, string> | null {
  if (action !== 'spot-onboard') return { ...vars };
  const check = d ? onboardCheckCommand(onboardSpec('relay', d)) : '';
  return check ? { ...vars, onboard_check: check } : null;
}

// ── live ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const REPO = resolve(import.meta.dir, '../../..');
export const onboardPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'guardian-spot-workers.yaml');
let cached: { path: string; done: OnboardDone } | null = null;
/** The live definition (cached per path) · throws on a broken section (a reader must not invent a fallback). */
export function loadOnboardDone(path = onboardPolicyPath()): OnboardDone {
  if (cached?.path === path) return cached.done;
  const { done, errors } = parseOnboardDone(readFileSync(path, 'utf8'));
  if (!done) throw new Error(`guardian-spot-workers.yaml ${errors.join(' · ')}`);
  cached = { path, done };
  return done;
}
/** The live kind of a host by name — the resource fact (preemptible · tags) when the registry knows it, otherwise permanent. */
export function liveOnboardKind(host: string, d: OnboardDone = loadOnboardDone()): { kind: OnboardKind; why: string } {
  let fact: OnboardHostFact = { host };
  try {
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const f = rf.resourceFacts().hosts.find(x => x.host === host) as (OnboardHostFact & { tags?: string[] }) | undefined;
    if (f) fact = { host, ...(typeof f.preemptible === 'boolean' ? { preemptible: f.preemptible } : {}), ...(f.tags ? { tags: f.tags } : {}) };
  } catch { /* registry unreadable → no evidence of spot billing */ }
  return onboardKindOf(fact, d);
}

/** Only the lanes of roles this worker actually received. Registry health changes invalidate older probes. */
export function spotOnboardBlock(f: Partial<import('../resource-facts/types.js').HostFact> | undefined): string | null {
  const { readinessCurrent, liveReadinessGate } = require('../host-readiness/index.js') as typeof import('../host-readiness/index.js');
  const { laneBlocks } = require('../host-readiness/contract.js') as typeof import('../host-readiness/contract.js');
  const { PURPOSE_ROLE, isRoutePurpose } = require('../resource-facts/route.js') as typeof import('../resource-facts/route.js');
  const row = f && readinessCurrent(f);
  if (!f || !row || row.verdict !== 'ready') return row?.failed.join(',') || 'readiness pending';
  if (f.registryHealth && f.registryHealth !== 'ready') return `registry ${f.registryHealth}`;
  const { done, contract } = liveReadinessGate();
  if (!contract || !done?.lanes?.length || !f.roles?.length) return 'onboard lanes unavailable';
  let blocked = 'no assigned onboard lane';
  for (const lane of done.lanes) {
    if (!isRoutePurpose(lane) || !contract.lanes.has(lane)) return `unknown onboard lane ${lane}`;
    if (!f.roles.includes(PURPOSE_ROLE[lane])) continue;
    const why = laneBlocks({ passed: row.passed ?? [] }, lane, contract);
    if (!why) return null;
    blocked = why;
  }
  return blocked;
}

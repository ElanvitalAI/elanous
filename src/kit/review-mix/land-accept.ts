// LAND-REVIEWER-ONE-SOURCE (CEO 12-09 08:0x «리뷰어에 agy neon · agy Claude 추가» ⊕ 12-05 «정책 정본 하나» · 12-16 #47005 실측:
// the land door (seat tool land-enqueue.sh) took a review only from terra · opus · claude · JUD · OP — the mix had moved Claude's
// half to gemini-acp (agy neon), so a clear gemini-acp verdict was refused and the same head re-reviewed by terra).
//
// The ONE land-door reviewer rule, read from the same review row the mix decides from (graphs/policies/llm/review.yaml):
//   accepted = a reviewer id of `review.reviewers` (the ids the mix can pick) ⊕ a judge of `review.land_accept.judges`
//              ⊕ (a result without a reviewer field only) a model token of `review.land_accept.legacy_models`
//   refused  = anything that names a `forbid` family (GLM · CEO 11-01 — checked first, beats every allow) ⊕ anything else (unknown).
//
// 세 얼굴: 관측 = one stdout line `ok <reviewer> <why>` | `refuse <code>: …` (land-enqueue prints it as its REFUSE reason) ·
//          판단 근거 = review.yaml reviewers ⊕ land_accept ⊕ uses.yaml forbid · 수복과 인계 = a refused review names the fix
//          (re-review through the mix · `eln self review <PR>`) · no bypass flag lives here.
import { llmPackView, readPolicyDoc } from '../resource-facts/llm-pack.js';
import { parseReviewMixPolicy, type ReviewMixPolicy } from './index.js';

export interface LandAcceptPolicy {
  /** The reviewer ids the mix can pick (review.reviewers keys). */
  readonly reviewers: readonly string[];
  /** Judgement writers that stand in for a review (OP waiver · the judge kingdom). */
  readonly judges: readonly string[];
  /** Model tokens accepted only on an old result that carries no reviewer field. */
  readonly legacyModels: readonly string[];
  /** Families never accepted (uses.yaml forbid). */
  readonly forbid: readonly string[];
}

export type LandAcceptVerdict =
  | { readonly ok: true; readonly reviewer: string; readonly why: 'mix-reviewer' | 'judge' | 'legacy-model' }
  | { readonly ok: false; readonly code: 'review-reviewer-forbidden' | 'review-reviewer-unknown'; readonly reason: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const strList = (v: unknown, path: string): string[] => {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && x.trim())) throw new Error(`land-accept policy: invalid ${path}`);
  return (v as string[]).map((x) => x.trim());
};

/** Build the land-door rule from the composed review row (the same doc parseReviewMixPolicy reads). Throws when `land_accept`
 *  is missing or names a forbidden family. */
export function parseLandAcceptPolicy(doc: unknown, policy: Pick<ReviewMixPolicy, 'reviewers' | 'forbid'> = parseReviewMixPolicy(doc)): LandAcceptPolicy {
  const raw = isObj(doc) && isObj(doc.land_accept) ? doc.land_accept : null;
  if (!raw) throw new Error('land-accept policy: invalid land_accept');
  const judges = strList(raw.judges, 'land_accept.judges');
  const legacyModels = raw.legacy_models === undefined ? [] : strList(raw.legacy_models, 'land_accept.legacy_models');
  const forbid = policy.forbid.map((f) => f.toLowerCase());
  for (const x of [...judges, ...legacyModels]) {
    if (forbid.some((f) => x.toLowerCase().includes(f))) throw new Error(`land-accept policy: ${x} names a forbidden family`);
  }
  return { reviewers: Object.keys(policy.reviewers), judges, legacyModels, forbid };
}

/** No path = the shipped pack · a path = that review-mix file (test fixture). */
export function loadLandAcceptPolicy(path?: string): LandAcceptPolicy {
  return parseLandAcceptPolicy(path ? readPolicyDoc(path, 'review-mix') : llmPackView('review-mix'));
}

/** The reviewer / model the land door reads from a saved review result: the first object (pre-order, like jq `..`) that has a
 *  `model` or `reviewer` key — the same row land-enqueue.sh selected before this rule moved here. `reviewer: null` = the key is
 *  ABSENT (an old result · the only case the legacy model tokens apply) · a present key that is empty or not a string = ''. */
export function reviewIdentity(doc: unknown): { reviewer: string | null; model: string } {
  const stack: unknown[] = [doc];
  while (stack.length) {
    const v = stack.shift();
    if (Array.isArray(v)) { stack.unshift(...v); continue; }
    if (!isObj(v)) continue;
    if ('model' in v || 'reviewer' in v) {
      const s = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
      return { reviewer: 'reviewer' in v ? s(v.reviewer) : null, model: s(v.model) };
    }
    stack.unshift(...Object.values(v));
  }
  return { reviewer: null, model: '' };
}

/** `grok(fallback)` and the like: the id before a parenthesised qualifier. */
const baseId = (reviewer: string): string => reviewer.replace(/\(.*\)$/, '').trim();

export function landReviewAccept(sel: { reviewer: string | null; model: string }, p: LandAcceptPolicy): LandAcceptVerdict {
  const shown = `reviewer=${sel.reviewer === null ? '(absent)' : sel.reviewer || '(empty)'} model=${sel.model || '-'}`;
  const hay = `${sel.reviewer ?? ''} ${sel.model}`.toLowerCase();
  const hit = p.forbid.find((f) => hay.includes(f));
  if (hit) return { ok: false, code: 'review-reviewer-forbidden', reason: `${shown} names forbidden family ${hit} (uses.yaml forbid · CEO 11-01) — re-review through the mix (eln self review <PR>)` };
  if (sel.reviewer !== null) {
    if (p.judges.includes(sel.reviewer)) return { ok: true, reviewer: sel.reviewer, why: 'judge' };
    const id = baseId(sel.reviewer);
    if (p.reviewers.includes(id)) return { ok: true, reviewer: id, why: 'mix-reviewer' };
  } else {
    const m = sel.model.toLowerCase();
    const tok = p.legacyModels.find((t) => m.includes(t.toLowerCase()));
    if (m && tok) return { ok: true, reviewer: tok, why: 'legacy-model' };
  }
  return { ok: false, code: 'review-reviewer-unknown', reason: `${shown} is not a review.yaml reviewer (${p.reviewers.join('|')}) nor a land_accept judge (${p.judges.join('|')}) — re-review through the mix (eln self review <PR>)` };
}

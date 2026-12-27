/**
 * The pr-binding POLICY (graphs/policies/pr-binding.yaml) as a leaf module: node built-ins + yaml + types only.
 * pr-binding.ts reaches cell-link → … → judge-butler/cards, which reads this policy while its module is evaluated; with the
 * policy inside pr-binding.ts, entering the cycle at pr-binding (e.g. importing loops/throughput-controller first) threw
 * «Cannot access 'PR_BINDING_POLICY' before initialization». A leaf is always fully evaluated before any importer reads it.
 * pr-binding.ts re-exports everything here, so existing importers are unchanged.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { BindingBasis, OwnAuthorRole, OwnEvidencePolicy } from './cell-link.js';

export interface PrBindingPolicy { readonly bases: readonly BindingBasis[]; readonly ownEvidence: OwnEvidencePolicy }
const AUTHOR_ROLES: readonly OwnAuthorRole[] = ['owner', 'writer', 'claimant', 'owner-hand', 'unattributed'];
// Local literal copy (not cell-link's BINDING_BASES value): this module must stay a leaf.
const KNOWN_BINDING_BASES: readonly BindingBasis[] = ['cell-line', 'title', 'branch', 'pipeline', 'own-evidence', 'follow-up'];

/** Built-in fallback — used only when graphs/policies/pr-binding.yaml is missing or malformed. Keep in step with the YAML. */
export const PR_BINDING_FALLBACK: PrBindingPolicy = {
  bases: KNOWN_BINDING_BASES,
  ownEvidence: {
    authors: AUTHOR_ROLES, pipelineAuthors: ['land-graph'], neverAuthors: ['JUDGE-BUTLER', 'JUD', 'JUD-*'], excludeCells: ['*-E4'],
    implementation: ['merged', '병합', '착지', 'landed', 'implementing', 'implements', 'implemented', '구현', '수리 PR', 'fix PR'],
    negation: ['무관', '미병합', 'not merged', 'unmerged', 'unrelated', 'not proof', 'irrelevant', '관련 없', '아님', '아니다', '아니며', '아니라', '아니고', '아닌',
      'not this cell', 'not the fix', '선행', 'precursor', 'predecessor', '대상 PR', 'subject PR', '겹침', 'overlap', '별개', '출처'],
  },
};
export const prBindingPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'pr-binding.yaml');

const strList = (v: unknown, what: string): string[] => {
  if (!Array.isArray(v) || !v.length || !v.every(x => typeof x === 'string' && x.trim())) throw new Error(`pr-binding policy: ${what} must be a non-empty list of strings`);
  return v.map(x => (x as string).trim());
};
/** Parse + validate (pure). Throws on a malformed policy (the caller falls back). */
export function parsePrBindingPolicy(text: string): PrBindingPolicy {
  const y = (parseYaml(text) ?? {}) as { bases?: unknown; own_evidence?: Record<string, unknown> };
  const bases = strList(y.bases, 'bases');
  const bad = bases.filter(b => !KNOWN_BINDING_BASES.includes(b as BindingBasis));
  if (bad.length) throw new Error(`pr-binding policy: unknown bases ${bad.join(', ')}`);
  const o = y.own_evidence ?? {};
  const authors = strList(o.authors, 'own_evidence.authors');
  const badA = authors.filter(a => !AUTHOR_ROLES.includes(a as OwnAuthorRole));
  if (badA.length) throw new Error(`pr-binding policy: unknown own_evidence.authors ${badA.join(', ')}`);
  return { bases: bases as BindingBasis[], ownEvidence: {
    authors: authors as OwnAuthorRole[], pipelineAuthors: Array.isArray(o.pipeline_authors) ? strList(o.pipeline_authors, 'own_evidence.pipeline_authors') : [],
    neverAuthors: strList(o.never_authors, 'own_evidence.never_authors'),
    excludeCells: Array.isArray(o.exclude_cells) ? strList(o.exclude_cells, 'own_evidence.exclude_cells') : [], implementation: strList(o.implementation, 'own_evidence.implementation'),
    negation: strList(o.negation, 'own_evidence.negation') } };
}
/** The ONE policy (graphs/policies/pr-binding.yaml); unreadable/malformed → the built-in fallback. */
export function loadPrBindingPolicy(path = prBindingPolicyPath()): PrBindingPolicy {
  try { return parsePrBindingPolicy(readFileSync(path, 'utf8')); } catch { return PR_BINDING_FALLBACK; }
}
export const PR_BINDING_POLICY: PrBindingPolicy = loadPrBindingPolicy();

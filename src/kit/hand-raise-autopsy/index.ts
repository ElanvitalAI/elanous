import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type HandRaiseRootCause =
  | 'ambiguous-criterion'
  | 'rule-conflict'
  | 'data-access'
  | 'unclear-authority'
  | 'policy-limit';

export interface HandRaiseEvidence {
  readonly cell: string;
  readonly reasons: readonly string[];
  readonly answerText: string;
  readonly rootCause?: HandRaiseRootCause;
  readonly hand?: string;
  readonly answeredBy?: string;
  readonly refs?: readonly string[];
}

export interface HandRaiseRootCauseRule {
  readonly id: HandRaiseRootCause;
  readonly label: string;
  readonly upstreamTarget: string;
  readonly upstreamPath: string;
  readonly reasonKeywords: readonly string[];
  readonly answerKeywords: readonly string[];
}

export interface HandRaiseAutopsyPolicy {
  readonly handsPerLandMax: number;
  readonly rootCauses: readonly HandRaiseRootCauseRule[];
}

const VALID_HAND_ROOT_CAUSES: ReadonlySet<string> = new Set<HandRaiseRootCause>([
  'ambiguous-criterion',
  'rule-conflict',
  'data-access',
  'unclear-authority',
  'policy-limit',
]);

export function isHandRaiseRootCause(value: string | null | undefined): value is HandRaiseRootCause {
  return typeof value === 'string' && VALID_HAND_ROOT_CAUSES.has(value);
}

export const defaultHandRaisePolicyPath = (root = resolve(import.meta.dir, '../../..')): string =>
  join(root, 'graphs', 'policies', 'hand-raise-autopsy.yaml');

/** Load and validate the 5-root-cause hand-raise autopsy policy YAML (fail-closed). */
export function loadHandRaiseAutopsyPolicy(policyPath = defaultHandRaisePolicyPath()): HandRaiseAutopsyPolicy {
  if (!existsSync(policyPath)) throw new Error(`hand-raise autopsy policy missing: ${policyPath}`);
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as {
    version?: unknown;
    kpi?: { hands_per_land_max?: unknown };
    root_causes?: unknown;
  } | null;
  if (!raw || raw.version !== 1) throw new Error('hand-raise autopsy policy: version must be 1');
  const maxRatio = raw.kpi?.hands_per_land_max;
  if (typeof maxRatio !== 'number' || !Number.isFinite(maxRatio) || maxRatio < 0) {
    throw new Error('hand-raise autopsy policy: kpi.hands_per_land_max must be a non-negative number');
  }
  if (!Array.isArray(raw.root_causes) || raw.root_causes.length !== VALID_HAND_ROOT_CAUSES.size) {
    throw new Error('hand-raise autopsy policy: root_causes must declare all 5 root-cause classes');
  }
  const seen = new Set<string>();
  const rootCauses: HandRaiseRootCauseRule[] = [];
  for (const item of raw.root_causes) {
    const r = item as Record<string, unknown> | null;
    const id = typeof r?.id === 'string' ? r.id : '';
    if (!VALID_HAND_ROOT_CAUSES.has(id) || seen.has(id)) {
      throw new Error(`hand-raise autopsy policy: invalid or duplicate root_cause id "${id}"`);
    }
    const label = typeof r?.label === 'string' ? r.label.trim() : '';
    const upstreamTarget = typeof r?.upstream_target === 'string' ? r.upstream_target.trim() : '';
    const upstreamPath = typeof r?.upstream_path === 'string' ? r.upstream_path.trim() : '';
    const reasonKeywords = Array.isArray(r?.reason_keywords)
      ? r.reason_keywords.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.toLowerCase())
      : [];
    const answerKeywords = Array.isArray(r?.answer_keywords)
      ? r.answer_keywords.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.toLowerCase())
      : [];
    if (!label || !upstreamTarget || !upstreamPath || !reasonKeywords.length) {
      throw new Error(`hand-raise autopsy policy: incomplete root_cause "${id}"`);
    }
    seen.add(id);
    rootCauses.push({
      id: id as HandRaiseRootCause,
      label,
      upstreamTarget,
      upstreamPath,
      reasonKeywords,
      answerKeywords,
    });
  }
  return { handsPerLandMax: maxRatio, rootCauses };
}

/** Classify a resolved hand-raise into one of 5 structural root causes using structured fields first, then answer text. */
export function classifyHandRaise(
  ev: HandRaiseEvidence,
  policy: HandRaiseAutopsyPolicy = loadHandRaiseAutopsyPolicy(),
): { cls: string; basis: 'structured' | 'text' | 'none' } {
  if (isHandRaiseRootCause(ev.rootCause)) {
    return { cls: `hand:${ev.rootCause}`, basis: 'structured' };
  }
  const reasonsJoined = ev.reasons.map(s => s.trim().toLowerCase()).filter(Boolean).join('\n');
  if (reasonsJoined) {
    for (const rule of policy.rootCauses) {
      if (rule.reasonKeywords.some(k => reasonsJoined.includes(k))) {
        return { cls: `hand:${rule.id}`, basis: 'structured' };
      }
    }
  }
  const answerLower = ev.answerText.trim().toLowerCase();
  if (answerLower) {
    for (const rule of policy.rootCauses) {
      if (rule.answerKeywords.some(k => answerLower.includes(k))
        || rule.reasonKeywords.some(k => answerLower.includes(k))) {
        return { cls: `hand:${rule.id}`, basis: 'text' };
      }
    }
  }
  return { cls: 'unclassified', basis: 'none' };
}

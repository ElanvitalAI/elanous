import { createHash } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { lowerGraphV2 } from '../graph-v2/lower.js';
import { edgeMapOf, graphVersionHash, parseGraphTemplateYaml, type GraphTemplateSpec } from './graph-yaml.js';

/** A review artifact, not permission to write a template or publish a PR. */
export interface GraphTemplatePromotion {
  readonly graphId: string;
  readonly previousSource: string;
  readonly promotedSource: string;
  readonly previousSourceHash: string;
  readonly promotedSourceHash: string;
  readonly previousGraphHash: string;
  readonly promotedGraphHash: string;
  readonly reason: string;
  readonly evidenceRunIds: readonly string[];
}

export type GraphTemplatePromotionResult =
  | { readonly ok: true; readonly promotion: GraphTemplatePromotion }
  | { readonly ok: false; readonly errors: readonly string[] };

const sourceHash = (source: string): string => createHash('sha256').update(source, 'utf8').digest('hex');

/** Parse a template source in either authoring form — a v2 bundle (`apiVersion: elanous.dev/graph/v2`, lowered so its
 *  `cap` and supervisors survive) or a v1 template. */
export function parseGraphTemplateSource(source: string): { template?: GraphTemplateSpec; errors: string[] } {
  let apiVersion: unknown;
  try { apiVersion = (parseYaml(source) as { apiVersion?: unknown } | null)?.apiVersion; } catch { /* the v1 parser reports it */ }
  const parsed = apiVersion === 'elanous.dev/graph/v2' ? lowerGraphV2(source) : parseGraphTemplateYaml(source);
  if (!parsed.template || parsed.errors.length) return { errors: parsed.errors.map(issue => `${issue.path}: ${issue.message}`) };
  return { template: parsed.template, errors: [] };
}

function validate(source: string): { template?: GraphTemplateSpec; errors: string[] } {
  const parsed = parseGraphTemplateSource(source);
  if (!parsed.template) return { errors: parsed.errors };
  const template = parsed.template;
  const edges = edgeMapOf(template);
  const reached = new Set<string>();
  const pending = [template.entryNode];
  while (pending.length) {
    const node = pending.pop()!;
    if (reached.has(node)) continue;
    reached.add(node);
    pending.push(...(edges[node] ?? []));
  }
  const errors = template.terminalNodes.filter(node => !reached.has(node)).map(node => `unreachable terminal: ${node}`);
  return { template, errors };
}

/** Validate both versions and produce a reversible, content-pinned proposal. L0 is human-reviewed, never auto-applied. */
export function proposeGraphTemplatePromotion(input: {
  readonly currentSource: string;
  readonly candidateSource: string;
  readonly reason: string;
  readonly evidenceRunIds: readonly string[];
}): GraphTemplatePromotionResult {
  if (!input || typeof input.currentSource !== 'string' || typeof input.candidateSource !== 'string' || typeof input.reason !== 'string') {
    return { ok: false, errors: ['source and reason must be strings'] };
  }
  const current = validate(input.currentSource);
  const candidate = validate(input.candidateSource);
  const errors = [...current.errors.map(e => `current: ${e}`), ...candidate.errors.map(e => `candidate: ${e}`)];
  if (!input.reason.trim()) errors.push('reason is required');
  if (!Array.isArray(input.evidenceRunIds) || input.evidenceRunIds.length === 0 || input.evidenceRunIds.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim()) || new Set(input.evidenceRunIds).size !== input.evidenceRunIds.length) errors.push('unique nonempty evidence run IDs without surrounding whitespace are required');
  if (current.template && candidate.template) {
    if (current.template.graphId !== candidate.template.graphId) errors.push('graph identity must not change');
    if (candidate.template.version <= current.template.version) errors.push('candidate version must increase');
    if (graphVersionHash(current.template) === graphVersionHash(candidate.template)) errors.push('candidate has no graph change');
  }
  if (errors.length || !current.template || !candidate.template) return { ok: false, errors };
  return { ok: true, promotion: {
    graphId: current.template.graphId, previousSource: input.currentSource, promotedSource: input.candidateSource,
    previousSourceHash: sourceHash(input.currentSource), promotedSourceHash: sourceHash(input.candidateSource),
    previousGraphHash: graphVersionHash(current.template), promotedGraphHash: graphVersionHash(candidate.template),
    reason: input.reason.trim(), evidenceRunIds: [...input.evidenceRunIds],
  } };
}

/** Return rollback content only if the exact promoted bytes are still current and the receipt is intact. */
export function rollbackGraphTemplatePromotion(currentSource: string, promotion: GraphTemplatePromotion):
  | { readonly ok: true; readonly source: string }
  | { readonly ok: false; readonly errors: readonly string[] } {
  if (typeof currentSource !== 'string' || !promotion || typeof promotion !== 'object') {
    return { ok: false, errors: ['invalid promotion receipt or current source'] };
  }
  const verified = proposeGraphTemplatePromotion({ currentSource: promotion.previousSource, candidateSource: promotion.promotedSource, reason: promotion.reason, evidenceRunIds: promotion.evidenceRunIds });
  if (!verified.ok) return { ok: false, errors: ['invalid promotion receipt', ...verified.errors] };
  const expected = verified.promotion;
  if (promotion.graphId !== expected.graphId || promotion.previousSourceHash !== expected.previousSourceHash || promotion.promotedSourceHash !== expected.promotedSourceHash || promotion.previousGraphHash !== expected.previousGraphHash || promotion.promotedGraphHash !== expected.promotedGraphHash) return { ok: false, errors: ['promotion receipt does not match its sources'] };
  if (sourceHash(currentSource) !== expected.promotedSourceHash) return { ok: false, errors: ['current source changed since promotion'] };
  return { ok: true, source: promotion.previousSource };
}

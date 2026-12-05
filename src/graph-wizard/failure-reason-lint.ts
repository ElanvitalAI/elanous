// FAILURE-REASON lint (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04) — a node that routes to a failure terminal must be able to
// record WHY. Policy (the only vocabulary) = graphs/policies/failure-reason.yaml. The runtime half is src/graph-runner/failure-reason.ts
// (a failed run always carries a reason or an explicit no-reason marker); this static half refuses graph shapes whose failure path
// has no reason source, so the marker never becomes the normal case.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isRecord } from '../primitives/guards.js';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';

export interface FailureReasonPolicy {
  readonly failure_terminals: readonly string[];
  readonly reason_kinds: readonly string[];
  /** Kind prefixes whose in-process kit handler records the thrown error as the node reason (`kit:`). */
  readonly reason_kind_prefixes: readonly string[];
  readonly reason_fields: readonly string[];
}
export interface FailureReasonFinding { readonly code: 'failure-without-reason'; readonly nodeId: string; readonly to: string; readonly message: string }

/** Parse the policy without I/O — every list must be present (fail-closed: a broken policy is an error, never «lint off»). */
export function parseFailureReasonPolicy(text: string): { policy?: FailureReasonPolicy; errors: string[] } {
  let raw: unknown;
  try { raw = parse(text); } catch (error) { return { errors: [`invalid policy YAML: ${String(error)}`] }; }
  if (!isRecord(raw)) return { errors: ['policy must be a mapping'] };
  const errors: string[] = [];
  for (const key of ['failure_terminals', 'reason_kinds', 'reason_kind_prefixes', 'reason_fields'] as const) {
    if (!Array.isArray(raw[key]) || !raw[key].length || !raw[key].every((v: unknown) => typeof v === 'string' && v.trim())) errors.push(`${key} must be a non-empty list of non-empty strings`);
  }
  return errors.length ? { errors } : { policy: raw as unknown as FailureReasonPolicy, errors };
}

export function loadFailureReasonPolicy(path = join(defaultGraphsDir(), 'policies/failure-reason.yaml')): { policy?: FailureReasonPolicy; errors: string[] } {
  try { return parseFailureReasonPolicy(readFileSync(path, 'utf8')); }
  catch (error) { return { errors: [`cannot read failure-reason policy ${path}: ${String(error)}`] }; }
}

const targetsOf = (edge: Record<string, unknown>): string[] => [
  ...(isRecord(edge.map) ? Object.values(edge.map).filter((v): v is string => typeof v === 'string') : []),
  ...(typeof edge.to === 'string' ? [edge.to] : []),
];

/** Findings for one parsed graph document (not a graph → []). Each = a node that can route to a failure terminal with no reason source. */
export function lintFailureReasons(graph: unknown, policy: FailureReasonPolicy): FailureReasonFinding[] {
  if (!isRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return [];
  const terminals = new Set(Array.isArray(graph.terminal_nodes) ? graph.terminal_nodes.filter((v): v is string => typeof v === 'string') : []);
  const failTerminals = new Set(policy.failure_terminals.filter(t => terminals.has(t)));
  if (!failTerminals.size) return [];
  const nodes = new Map(graph.nodes.filter(isRecord).filter(n => typeof n.node_id === 'string').map(n => [n.node_id as string, n] as const));
  const edges = graph.edges.filter(isRecord);
  const joinTargets = new Set(edges.map(e => e.join).filter((v): v is string => typeof v === 'string'));
  const out: FailureReasonFinding[] = []; const seen = new Set<string>();
  for (const edge of edges) {
    const from = typeof edge.from === 'string' ? edge.from : null;
    if (!from || terminals.has(from)) continue;
    const to = targetsOf(edge).find(t => failTerminals.has(t));
    if (!to || seen.has(from)) continue;
    const node = nodes.get(from);
    if (!node) continue;
    const recipe = typeof node.recipe === 'string' ? node.recipe.trim() : '';
    const hasSource = (recipe !== '' && recipe !== 'none')
      || (typeof node.kind === 'string' && (policy.reason_kinds.includes(node.kind) || policy.reason_kind_prefixes.some(p => (node.kind as string).startsWith(p))))
      || policy.reason_fields.some(f => node[f] !== undefined && node[f] !== null)
      || joinTargets.has(from);
    if (hasSource) continue;
    seen.add(from);
    out.push({ code: 'failure-without-reason', nodeId: from, to,
      message: `node ${from} (${String(node.kind ?? '?')} · recipe ${recipe || 'none'}) routes to failure terminal ${to} but nothing in it can record why — give it a recipe, a reason kind/field (graphs/policies/failure-reason.yaml) or a \`why:\`` });
  }
  return out;
}

/** Lint YAML text (malformed YAML throws — the caller reports it). */
export function lintFailureReasonsYaml(yamlText: string, policy: FailureReasonPolicy): FailureReasonFinding[] {
  return lintFailureReasons(parse(yamlText), policy);
}

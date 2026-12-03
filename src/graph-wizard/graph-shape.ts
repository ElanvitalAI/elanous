import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { isRecord } from '../primitives/guards.js';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';

export interface GraphShapePolicy {
  decision_kinds: string[];
  llm_kinds: string[];
  deterministic_words: string[];
  terminal_fail_nodes: string[];
  min_branch_targets: number;
}
export interface GraphShapeWarning { code: string; nodeId?: string; message: string }

/** Parse and validate policy text without I/O; report all missing or malformed fields. */
export function parseGraphShapePolicy(text: string): { policy?: GraphShapePolicy; errors: string[] } {
  let raw: unknown;
  try { raw = parse(text); } catch (error) { return { errors: [`invalid policy YAML: ${String(error)}`] }; }
  if (!isRecord(raw)) return { errors: ['policy must be a mapping'] };
  const errors: string[] = [];
  for (const key of ['decision_kinds', 'llm_kinds', 'deterministic_words', 'terminal_fail_nodes'] as const) {
    if (!Array.isArray(raw[key]) || !raw[key].length || !raw[key].every((v: unknown) => typeof v === 'string' && v.trim())) {
      errors.push(`${key} must be a non-empty list of non-empty strings`);
    }
  }
  if (!Number.isSafeInteger(raw.min_branch_targets) || (raw.min_branch_targets as number) < 2) errors.push('min_branch_targets must be an integer of at least 2');
  return errors.length ? { errors } : { policy: raw as unknown as GraphShapePolicy, errors };
}

export function loadGraphShapePolicy(path = join(defaultGraphsDir(), 'policies/graph-shape.yaml')): { policy?: GraphShapePolicy; errors: string[] } {
  try { return parseGraphShapePolicy(readFileSync(path, 'utf8')); }
  catch (error) { return { errors: [`cannot read graph shape policy ${path}: ${String(error)}`] }; }
}

/** Warnings are advisory; malformed YAML or a non-graph document is an error. */
export function lintGraphShape(yamlText: string, policy: GraphShapePolicy): { warnings: GraphShapeWarning[] } {
  const graph: unknown = parse(yamlText);
  if (!isRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) throw new Error('graph YAML must contain nodes and edges arrays');
  const warnings: GraphShapeWarning[] = [];
  const nodes = graph.nodes.filter(isRecord);
  const hasDecision = nodes.some(node => typeof node.kind === 'string' && policy.decision_kinds.includes(node.kind));
  const branching = graph.edges.filter(isRecord).find(edge => {
    if (edge.branches != null) return true;
    if (!isRecord(edge.map)) return false;
    const targets = Object.values(edge.map).filter((v): v is string => typeof v === 'string' && !policy.terminal_fail_nodes.includes(v));
    return new Set(targets).size >= policy.min_branch_targets;
  });
  if (branching && !hasDecision) warnings.push({ code: 'branches-without-decision', ...(typeof branching.from === 'string' ? { nodeId: branching.from } : {}), message: 'Branching graph has no decision node; expose choices with a decision kind.' });
  for (const node of nodes) {
    if (typeof node.kind !== 'string' || !policy.llm_kinds.includes(node.kind)) continue;
    const names = [node.node_id, node.recipe].filter((v): v is string => typeof v === 'string').map(v => v.toLowerCase());
    if (policy.deterministic_words.some(word => {
      const escaped = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`);
      return names.some(name => pattern.test(name));
    })) {
      warnings.push({ code: 'llm-doing-deterministic-work', ...(typeof node.node_id === 'string' ? { nodeId: node.node_id } : {}), message: 'LLM node appears to perform deterministic work; use code for deterministic steps.' });
    }
  }
  return { warnings };
}

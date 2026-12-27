// WAIT-REASON lint — an edge whose successor does not read anything its predecessor outputs is a pure wait (ordering with no data
// flowing across it). That is legitimate, but it must say so: the edge carries a non-empty `reason:` (an edge `reason` is already an
// optional edge field in graphs/_schema/graph.v2.schema.yaml). `reason` is a string for the whole edge, or a map {<destination>: <string>}.
//
// Measured on purpose only where both ends declare a `contract` (inputs/outputs): a node without one says nothing about what it reads,
// so no claim is made (no false positive). Self loops (retry) and edges into/out of contract-less nodes are skipped.
// A successor that reads `$<from>` or `$<from>.<field>` in `with`/`input`/`map` is data flow, not a wait.
// The repo's existing waits are held by a ratchet (graphs/policies/wait-reason-baseline.json) — new ones fail, fixed ones must leave it.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { isRecord } from '../primitives/guards.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';

export interface WaitReasonFinding {
  readonly code: 'wait-without-reason';
  readonly graphId: string;
  readonly from: string;
  readonly to: string;
  readonly message: string;
}

interface NodeContractIO {
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const stringList = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function reasonFor(reason: unknown, to: string): boolean {
  if (nonEmpty(reason)) return true;
  return isRecord(reason) && nonEmpty(reason[to]);
}

function destinationsOf(edge: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof edge.to === 'string') out.push(edge.to);
  if (isRecord(edge.map)) out.push(...Object.values(edge.map).filter((v): v is string => typeof v === 'string'));
  if (isRecord(edge.branches)) for (const list of Object.values(edge.branches)) if (Array.isArray(list)) out.push(...list.filter((v): v is string => typeof v === 'string'));
  return [...new Set(out)];
}

function containsBindingTo(value: unknown, from: string): boolean {
  if (typeof value === 'string') return value === `$${from}` || value.startsWith(`$${from}.`);
  if (Array.isArray(value)) return value.some(item => containsBindingTo(item, from));
  if (isRecord(value)) return Object.values(value).some(item => containsBindingTo(item, from));
  return false;
}

function readsPredecessor(from: string, a: NodeContractIO, b: NodeContractIO, rawTo: Record<string, unknown> | undefined): boolean {
  if (b.inputs.some(input => a.outputs.includes(input))) return true;
  if (!rawTo) return false;
  return containsBindingTo(rawTo.with, from) || containsBindingTo(rawTo.input, from) || containsBindingTo(rawTo.map, from);
}

/** Findings for one graph file's text (either form). Unparseable / not a graph → []. */
export function lintWaitReasonsYaml(source: string, file = 'graph.yaml'): WaitReasonFinding[] {
  let raw: unknown;
  try { raw = parse(source); } catch { return []; }
  if (!isRecord(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return [];
  const parsed = parseGraphTemplateYaml(source, file);
  const graphId = parsed.template?.graphId
    ?? (isRecord(raw.graph) && nonEmpty(raw.graph.id) ? raw.graph.id.trim()
      : nonEmpty(raw.graph_id) ? raw.graph_id.trim() : undefined);
  if (!graphId) return [];

  const contracts = new Map<string, NodeContractIO>();
  for (const node of parsed.template?.nodes ?? []) {
    if (node.contract) contracts.set(node.nodeId, node.contract);
  }
  const rawNodes = new Map<string, Record<string, unknown>>();
  for (const rawNode of raw.nodes.filter(isRecord)) {
    const id = typeof rawNode.id === 'string' ? rawNode.id : typeof rawNode.node_id === 'string' ? rawNode.node_id : '';
    if (!id) continue;
    rawNodes.set(id, rawNode);
    // lowerGraphV2 omits explicit `contract` on non-call/non-capability nodes outside graphs/; read it directly so unshipped weaves are checked too.
    if (!contracts.has(id) && isRecord(rawNode.contract)) {
      contracts.set(id, { inputs: stringList(rawNode.contract.inputs), outputs: stringList(rawNode.contract.outputs) });
    }
  }

  const out: WaitReasonFinding[] = []; const seen = new Set<string>();
  for (const edge of raw.edges.filter(isRecord)) {
    const from = typeof edge.from === 'string' ? edge.from : '';
    const a = contracts.get(from);
    if (!a) continue;
    for (const to of destinationsOf(edge)) {
      if (to === from) continue;
      const b = contracts.get(to);
      if (!b) continue;
      if (readsPredecessor(from, a, b, rawNodes.get(to))) continue;
      if (reasonFor(edge.reason, to)) continue;
      const key = `${from}->${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ code: 'wait-without-reason', graphId, from, to,
        message: `edge ${from} → ${to}: ${to} reads none of ${from}'s outputs [${a.outputs.join(', ')}] — it only waits; add a non-empty \`reason:\` to the edge saying why it must wait` });
    }
  }
  return out;
}

export interface WaitBaseline { readonly waits: readonly string[] }
/** Stable ratchet key for a finding: `<graphId>: <from> -> <to>`. */
export const waitKey = (f: Pick<WaitReasonFinding, 'graphId' | 'from' | 'to'>): string => `${f.graphId}: ${f.from} -> ${f.to}`;

/** Compare findings with the ratchet: `added` = new unexplained waits (fail) · `stale` = baseline entries no longer a finding (remove them). */
export function diffWaitBaseline(findings: readonly WaitReasonFinding[], baseline: readonly string[]): { added: WaitReasonFinding[]; stale: string[] } {
  const held = new Set(baseline); const current = new Set(findings.map(waitKey));
  return { added: findings.filter(f => !held.has(waitKey(f))), stale: baseline.filter(k => !current.has(k)) };
}

export function readWaitBaseline(path: string): string[] {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(parsed) || !Array.isArray(parsed.waits) || !parsed.waits.every(v => typeof v === 'string')) throw new Error(`wait-reason baseline ${path}: expected { "waits": string[] }`);
  return parsed.waits as string[];
}

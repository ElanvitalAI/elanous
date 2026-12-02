// Elan graph — an Elan changes its own workflow (대표 12-03 00:xx S7.c 결정): «L2 어휘 안 노드 추가는 스스로 적용 — 단 매 변경마다
// ① 영수(무엇·왜·근거 신호·전후 그래프 해시) ② 되돌리기(직전 그래프 판으로 1명령 롤백 · 효과 나쁘면 감독 틱이 자동 롤백). L3(재계획·
// 어휘 밖)은 계속 제안 봉투.»
//
// S: the Elan's workflow (pack graph · graph runner v2 YAML) was fixed per template — a lesson like «run a verify step after work here»
//    had nowhere to go but a person's edit.
// C: ops graphs already gate changes (opsArgDecision · effectiveCap = min(parent, graph, node) · ops-work.yaml levels), but nothing
//    applied a node change, kept the before/after, or took it back.
// Q: how does an Elan grow its own graph by itself without losing the way back?
// A: an append-only version log beside the Elan state (`<packRoot>/<template>/graph.jsonl` · the template file is never rewritten):
//    apply = the same gate (opsArgDecision · vocabulary = the recipes the graph already uses) → a new version line with its receipt;
//    rollback = one line back to the previous version (eln elan rollback <template>) · the supervise tick rolls back by itself when
//    the first run on a new version fails (effect bad). Out of the vocabulary = a replan proposal (never applied here).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { loadOpsWorkPolicy, opsArgDecision, type ArgVerdict, type OpsHeader } from '../../kit/ops-work/index.js';
import { DEFAULT_ELAN_WORKFLOW, parseElanWorkflow } from './elan-pack.js';

export interface ElanGraphReceipt {
  /** What changed — `add-node <id> (<recipe>) after <anchor>` or `rollback to v<n>`. */
  readonly what: string;
  readonly why: string;
  /** The signal that grounded it (a failure shape · a done-when miss · a person's note). */
  readonly signal: string;
  readonly by: string;
  readonly beforeHash: string;
  readonly afterHash: string;
  readonly at: string;
}
type GraphLine =
  | { type: 'version'; version: number; text: string; hash: string; receipt: ElanGraphReceipt; judged?: 'helped' }
  | { type: 'rollback'; version: number; to: number; text: string; hash: string; receipt: ElanGraphReceipt; auto: boolean }
  | { type: 'effect'; version: number; effect: 'helped'; at: string };

export interface ElanGraphNow {
  readonly version: number;
  readonly text: string;
  readonly hash: string;
  /** The version came from an applied change whose effect is not judged yet (its first run decides: helped or rolled back). */
  readonly onTrial: boolean;
  readonly receipts: readonly ElanGraphReceipt[];
}

export const graphHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16);
const fileOf = (packRoot: string, template: string): string => join(packRoot, template, 'graph.jsonl');

function readLines(packRoot: string, template: string): GraphLine[] {
  const f = fileOf(packRoot, template);
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as GraphLine]; } catch { return []; } });
}
function append(packRoot: string, template: string, line: GraphLine): void {
  mkdirSync(join(packRoot, template), { recursive: true });
  appendFileSync(fileOf(packRoot, template), `${JSON.stringify(line)}\n`);
}

/** The graph the Elan runs now: the template's (version 1) or the latest applied / rolled-back version. */
export function currentElanGraph(packRoot: string, template: string, baseText: string): ElanGraphNow {
  const base = baseText || DEFAULT_ELAN_WORKFLOW;
  let now: ElanGraphNow = { version: 1, text: base, hash: graphHash(base), onTrial: false, receipts: [] };
  const receipts: ElanGraphReceipt[] = [];
  for (const l of readLines(packRoot, template)) {
    if (l.type === 'effect') { if (l.version === now.version) now = { ...now, onTrial: false }; continue; }
    receipts.push(l.receipt);
    now = { version: l.version, text: l.text, hash: l.hash, onTrial: l.type === 'version', receipts };
  }
  return { ...now, receipts };
}

export interface ElanAddNode {
  /** The node the new one follows (its ok edge now goes to the new node; the new node's ok goes where the anchor's went). */
  readonly after: string;
  readonly node: { readonly id: string; readonly kind: string; readonly recipe: string; readonly input?: Readonly<Record<string, unknown>> };
  readonly why: string;
  readonly signal: string;
}
export type ElanGraphChange =
  | { readonly applied: true; readonly verdict: ArgVerdict; readonly version: number; readonly receipt: ElanGraphReceipt }
  | { readonly applied: false; readonly verdict: ArgVerdict; readonly why: string };

const recipesOf = (text: string): string[] => parseElanWorkflow(text).graph?.nodes.map(n => n.recipe) ?? [];

/** One add-node on the Elan's own graph, through the ARG gate. `cap` = the template's effective cap (min(parent, task.cap)). */
export function applyElanAddNode(packRoot: string, template: string, baseText: string, by: string, cap: number, change: ElanAddNode, now: Date): ElanGraphChange {
  const cur = currentElanGraph(packRoot, template, baseText);
  const parsed = parseElanWorkflow(cur.text).graph!;
  const header: OpsHeader = { owner: by, purpose: `Elan ${template} workflow`, replaces: [], supervisor: by.toUpperCase(),
    arg: { cap, nodes: {}, frozen: [...parsed.terminalNodes] } };
  const verdict = opsArgDecision(header, { kind: 'add-node', node: change.after, newNode: change.node, by, reason: change.why }, loadOpsWorkPolicy(), cap, recipesOf(cur.text));
  if (verdict.disposition !== 'apply') return { applied: false, verdict, why: verdict.why };
  const doc = parseYaml(cur.text) as { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] };
  if (doc.nodes.some(n => n.node_id === change.node.id)) return { applied: false, verdict, why: `node ${change.node.id} is already in the graph` };
  const edge = doc.edges.find(e => e.from === change.after && e.map && typeof e.map === 'object');
  const map = (edge?.map ?? {}) as Record<string, string>;
  if (!edge || !map.ok) return { applied: false, verdict, why: `${change.after} has no ok edge to follow` };
  const okTarget = map.ok; const failTarget = map.fail ?? parsed.terminalNodes[parsed.terminalNodes.length - 1]!;
  doc.nodes.splice(doc.nodes.findIndex(n => n.node_id === change.after) + 1, 0,
    { node_id: change.node.id, kind: change.node.kind, recipe: change.node.recipe, max_visits: 1, ...(change.node.input ? { input: change.node.input } : {}) });
  edge.map = { ...map, ok: change.node.id };
  doc.edges.push({ from: change.node.id, on: 'outcome', map: { ok: okTarget, fail: failTarget } });
  const text = stringifyYaml(doc);
  const check = parseElanWorkflow(text);
  if (check.errors.length) return { applied: false, verdict, why: `the changed graph does not parse: ${check.errors.join(' · ')}` };
  const receipt: ElanGraphReceipt = { what: `add-node ${change.node.id} (${change.node.recipe}) after ${change.after}`, why: change.why, signal: change.signal, by,
    beforeHash: cur.hash, afterHash: graphHash(text), at: now.toISOString() };
  const version = Math.max(cur.version, ...readLines(packRoot, template).map(l => l.version)) + 1;
  append(packRoot, template, { type: 'version', version, text, hash: receipt.afterHash, receipt });
  return { applied: true, verdict, version, receipt };
}

/** Back to the version before the current one (one command · `eln elan rollback <template>`) — the rollback is itself a version. */
export function rollbackElanGraph(packRoot: string, template: string, baseText: string, by: string, why: string, auto: boolean, now: Date): { version: number; to: number; receipt: ElanGraphReceipt } | null {
  const lines = readLines(packRoot, template);
  const cur = currentElanGraph(packRoot, template, baseText);
  if (cur.version === 1) return null;
  // the version the current one replaced: walk the log, remembering what was live before each line
  let live: { version: number; text: string } = { version: 1, text: baseText || DEFAULT_ELAN_WORKFLOW };
  let before = live;
  for (const l of lines) { if (l.type === 'effect') continue; before = live; live = { version: l.version, text: l.text }; }
  const version = Math.max(...lines.map(l => l.version)) + 1;
  const receipt: ElanGraphReceipt = { what: `rollback to v${before.version}`, why, signal: auto ? 'effect bad: the first run on the new version failed' : 'one-command rollback', by,
    beforeHash: cur.hash, afterHash: graphHash(before.text), at: now.toISOString() };
  append(packRoot, template, { type: 'rollback', version, to: before.version, text: before.text, hash: receipt.afterHash, receipt, auto });
  return { version, to: before.version, receipt };
}

/** The first run on a version on trial passed — the change stays (no more auto rollback for it). */
export function markElanGraphHelped(packRoot: string, template: string, version: number, now: Date): void {
  append(packRoot, template, { type: 'effect', version, effect: 'helped', at: now.toISOString() });
}

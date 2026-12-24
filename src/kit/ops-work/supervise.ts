// KIT ops-work · supervise — ops 그래프의 ARG 한 턴 (대표 12-01 12:5x «그래프 러너는 감독자 지정을 통해서 지능적 간선 추가 대응 등 ARG 도 된다»
// · 13:0x «반드시 지정하지 않아도 된다 · 다이나믹 대응이 필요하다면»).
//
// S: 레일 설치가 호스트 하나 사정으로 실패하면 셸은 rc 하나로 끝났고, 사람이 다시 돌렸다(11-29~12-01 정규 레일 연속 실패).
// C: 재시도는 «같은 단계를 한 번 더» 일 뿐인데 그 판단·기록·효과 측정을 맡은 자리가 없었다 — 그리고 merge 같은 비가역 단계는 절대 그러면 안 된다.
// Q: 감독자가 실패한 런에 간선을 붙여 이어 가되, 상한(L0~L3) 밖 변경과 비가역 노드는 막고, 그 변경이 효과가 있었는지 남기려면?
// A: 실패 런 하나 → 실패 노드 → 감독자 결정(포트 · 기본 = 머리 ops.arg.on_fail 선언 규칙 · 목소리 턴은 같은 포트) → opsArgDecision
//    (effectiveCap = min(부모, 그래프, 노드) · frozen 거부 · L3 = 제안) → apply 면 같은 런을 이어서 돌린다(retry-edge = 재진입 노드부터 ·
//    bypass-edge = 우회 노드부터 · param = 노드 파라미터 패치 후 재진입) → 원장 arg-changes.jsonl 에 결정·결과·효과(helped | no-effect).
//    효과 없음 = 그 변경은 런 국소라 자동으로 사라진다(되돌림 행) · 같은 규칙이 effect_window_runs 번 연속 효과 없으면 «규칙 은퇴 제안».
//
// 세 얼굴: 관측 = arg-changes.jsonl(decided · applied · effect · rolled-back · retire-proposal) ⊕ 이어 간 그래프 런 /
//   판단 근거 = 머리 ops(supervisor · arg) ⊕ ops-work.yaml arg / 수복과 인계 = 거부 = 행 하나(주인이 본다) · 제안 = 주인 포트(카드).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parse } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { opsArgDecision, readOpsHeader, type ArgChange, type ArgChangeKind, type ArgVerdict, type OpsWorkPolicy } from './index.js';
import { failedNodes } from './step.js';
import type { GraphRunOptions, GraphRunState } from '../../graph-runner/runner.js';

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

export interface FailureView { readonly graphId: string; readonly runId: string; readonly node: string; readonly detail: string }
export type DecidePort = (f: FailureView) => ArgChange | null | Promise<ArgChange | null>;

/** The declared rule (ops.arg.on_fail: { <node>: retry-edge | bypass-edge:<to> | param:<key>=<value> }) as the supervisor's change. */
export function declaredDecision(doc: Record<string, unknown>): DecidePort {
  const { header } = readOpsHeader(doc);
  const rules = rec(rec(rec(doc.ops).arg).on_fail);
  return (f) => {
    const rule = rules[f.node];
    if (typeof rule !== 'string' || !header?.supervisor) return null;
    const by = header.supervisor; const reason = `declared on_fail rule for ${f.node}: ${rule} (${f.detail.slice(0, 160)})`;
    if (rule === 'retry-edge') return { kind: 'retry-edge', node: f.node, to: f.node, by, reason };
    const bypass = /^bypass-edge:([a-z][a-z0-9-]*)$/u.exec(rule);
    if (bypass) return { kind: 'bypass-edge', node: f.node, to: bypass[1]!, by, reason };
    const param = /^param:([a-z_]+)=(\d+)$/u.exec(rule);
    if (param) return { kind: 'param', node: f.node, param: { key: param[1]!, value: Number(param[2]) }, by, reason };
    return null;
  };
}

/** The first node of the run whose output did not succeed, skipping the graph's builtin bookkeeping nodes (incident · unlock). */
export function failingNode(state: Pick<GraphRunState, 'nodes'>, doc: Record<string, unknown>): FailureView | null {
  const builtins = new Set((Array.isArray(doc.nodes) ? doc.nodes : []).map(rec).filter(n => typeof rec(n.input).builtin === 'string' && rec(n.input).builtin !== 'lock-acquire').map(n => String(n.node_id)));
  for (const record of state.nodes) {
    if (builtins.has(record.nodeId)) continue;
    const f = failedNodes({ [record.nodeId]: record.output });
    if (f.length || record.ok === false) return { graphId: String(doc.graph_id), runId: '', node: record.nodeId, detail: f[0] ?? `${record.nodeId} not ok` };
  }
  return null;
}

export interface ArgLedgerRow { readonly at: string; readonly graphId: string; readonly runId: string; readonly phase: 'decided' | 'applied' | 'effect' | 'rolled-back' | 'retire-proposal';
  readonly change?: ArgChange | null; readonly verdict?: ArgVerdict; readonly effect?: 'helped' | 'no-effect'; readonly note?: string }

export function readArgLedger(path: string): ArgLedgerRow[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as ArgLedgerRow]; } catch { return []; } });
}

/** Bloom 5: for one (graph · node · kind) rule, the effect rows newest first — retire when the last `window` all show no effect. */
export function ruleEffect(rows: readonly ArgLedgerRow[], graphId: string, node: string, kind: ArgChangeKind, window: number): { helped: number; total: number; retire: boolean } {
  const mine = rows.filter(r => r.phase === 'effect' && r.graphId === graphId && r.change?.node === node && r.change?.kind === kind);
  const helped = mine.filter(r => r.effect === 'helped').length;
  const last = mine.slice(-window);
  return { helped, total: mine.length, retire: window > 0 && last.length >= window && last.every(r => r.effect === 'no-effect') };
}

export interface SuperviseInput {
  readonly graphPath: string;
  readonly runId: string;
  /** The graph runs' state root (the runner's deps.root). */
  readonly root: string;
  readonly policy: OpsWorkPolicy;
  readonly argLedgerPath: string;
  readonly decide?: DecidePort;
  /** The parent's remaining cap (a graph launched as a child inherits min(parent, own)). */
  readonly parentCap?: number;
  /** L3 proposals go to the owner (live = an incident card) — never applied here. */
  readonly propose?: (owner: string, change: ArgChange, verdict: ArgVerdict) => void;
  readonly now?: () => Date;
  /** Passed to the resumed runGraph (tests: the fake shell world · live: nothing). */
  readonly runOptions?: Pick<GraphRunOptions, 'deps' | 'quiet'>;
}
export interface SuperviseResult {
  readonly failure: FailureView | null; readonly change: ArgChange | null; readonly verdict: ArgVerdict | null;
  readonly resumed?: GraphRunState; readonly effect?: 'helped' | 'no-effect'; readonly retire?: boolean;
}

/** One supervisor turn over one failed ops run. Never touches a done run · a fixed graph (no supervisor) is refused at the gate. */
export async function superviseOpsRun(input: SuperviseInput): Promise<SuperviseResult> {
  const { readGraphRun, runGraph } = await import('../../graph-runner/runner.js');
  const now = input.now ?? (() => new Date());
  const doc = rec(readGraphFile(input.graphPath));
  const graphId = String(doc.graph_id);
  const state = readGraphRun(graphId, input.runId, input.root);
  const write = (row: Omit<ArgLedgerRow, 'at' | 'graphId' | 'runId'>) => {
    mkdirSync(dirname(input.argLedgerPath), { recursive: true });
    appendFileSync(input.argLedgerPath, `${JSON.stringify({ at: now().toISOString(), graphId, runId: input.runId, ...row })}\n`);
  };
  if (state.status !== 'failed') return { failure: null, change: null, verdict: null };
  const failed = failingNode(state, doc);
  if (!failed) return { failure: null, change: null, verdict: null };
  const failure = { ...failed, runId: input.runId };
  const { header } = readOpsHeader(doc);
  const change = await (input.decide ?? declaredDecision(doc))(failure);
  if (!change) { write({ phase: 'decided', change: null, note: `no change for ${failure.node}` }); return { failure, change: null, verdict: null }; }
  const verdict = opsArgDecision(header, change, input.policy, input.parentCap ?? 3);
  write({ phase: 'decided', change, verdict });
  if (verdict.disposition === 'refuse') return { failure, change, verdict };
  if (verdict.disposition === 'propose') { input.propose?.(header?.owner ?? 'OP', change, verdict); return { failure, change, verdict }; }
  if (change.kind === 'add-node' || change.kind === 'remove-node' || change.kind === 'replan') {
    // ops graphs have no node applier (the Elan graph has one · elan-graph.ts) — an allowed node change still goes to the owner as a card
    const card: ArgVerdict = { disposition: 'propose', effectiveCap: verdict.effectiveCap, required: verdict.required, why: `${change.kind} on an ops graph: no node applier here — owner card` };
    write({ phase: 'decided', change, verdict: card });
    input.propose?.(header?.owner ?? 'OP', change, card);
    return { failure, change, verdict: card };
  }
  const reentry = rec(rec(rec(doc.ops).arg).reentry);
  const from = change.kind === 'bypass-edge' ? change.to! : typeof reentry[change.node] === 'string' ? String(reentry[change.node]) : change.node;
  const prior = rec(rec(state.input).__ops_params);
  const patch = change.kind === 'param' && change.param
    ? { __ops_params: { ...prior, [change.node]: { ...rec(prior[change.node]), [change.param.key]: change.param.value } } } : undefined;
  write({ phase: 'applied', change, verdict, note: `resume from ${from}` });
  const resumed = await runGraph(input.graphPath, { resumeRunId: input.runId, fromNodeId: from, useCurrentGraph: true,
    ...(patch ? { resumeInputPatch: patch } : {}), ...(input.runOptions ?? {}) });
  const effect = resumed.status === 'done' ? 'helped' : 'no-effect';
  write({ phase: 'effect', change, effect });
  if (effect === 'no-effect') write({ phase: 'rolled-back', change, note: 'run-local change ended with the run — no effect' });
  const tally = ruleEffect(readArgLedger(input.argLedgerPath), graphId, change.node, change.kind, input.policy.arg.effectWindowRuns);
  if (tally.retire) {
    write({ phase: 'retire-proposal', change, note: `${change.kind} on ${change.node}: ${tally.helped}/${tally.total} helped — last ${input.policy.arg.effectWindowRuns} no effect` });
    input.propose?.(header?.owner ?? 'OP', change, { disposition: 'propose', effectiveCap: verdict.effectiveCap, required: verdict.required, why: 'retire the on_fail rule (no effect)' });
  }
  return { failure, change, verdict, resumed, effect, retire: tally.retire };
}

if (import.meta.main) {
  const [graphPath, runId] = process.argv.slice(2);
  if (!graphPath || !runId) { console.error('usage: bun src/kit/ops-work/supervise.ts <graph.yaml> <runId>'); process.exit(2); }
  const { loadOpsWorkPolicy } = await import('./index.js');
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const policy = loadOpsWorkPolicy();
  const stateRoot = process.env.ELANOUS_STATE_DIR || effectiveInstanceRoot();
  const r = await superviseOpsRun({ graphPath, runId, root: stateRoot, policy, argLedgerPath: policy.arg.ledger.replaceAll('{stateRoot}', stateRoot) });
  console.log(JSON.stringify({ outcome: r.effect === 'helped' ? 'ok' : r.verdict ? r.verdict.disposition : 'none', failure: r.failure, change: r.change, verdict: r.verdict, effect: r.effect ?? null, status: r.resumed?.status ?? null }));
}

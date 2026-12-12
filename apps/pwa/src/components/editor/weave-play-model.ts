// WEAVE-PLAY-CANVAS (0.4.13 · 내부 문서 `WEAVE-PLAY`) — the canvas Play as a pure model (no DOM · no fetch).
//
// S: the toolbar's «데모 실행» ran the saved graph on the real runner — no draft, no partial run, no breakpoint, no edge table.
// C: the daemon's Play door answers `PlayResult` (run-ledger steps ⊕ outputs ⊕ interventions) and an `EdgeReport`; the canvas
//    must draw them with the overlay it already has (run-overlay.ts) — recomputing nothing.
// Q: what does the canvas send for ▶ / ⏭ 여기부터 / ⏸ 여기서 멈춤 / 바꾸고 이어 돌리기, and how does a result become badges?
// A: request builders (`playRequest` · `continueRequest`) ⊕ projections (`overlayLedgerOf` → `runOverlay()` → `canvasStatusOf`)
//    ⊕ table/tab helpers below. The phase machine is `phaseOf` (idle → playing → done|failed|paused|needs-human).
//
// 세 얼굴: 관측 = the status line names the set, the universe and the cost («sim · 0원») / 판단 근거 = only the PlayResult
//          fields (status · pausedAt · steps) — no guess from timing / 수복과 인계 = a refusal keeps its server lines; a
//          live edit value that is not JSON is sent as text; an unknown output kind falls into «json».
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { runOverlay, type OverlayNodeState, type RunOverlay, type RunOverlayLedger } from '../workflows/run-overlay';
import type { NodeRunStatus } from '../workflows/run-status-helpers';
import type { EdgeReport, EdgeRow, PlayAssumptionSet, PlayAssumptionsDoc, PlayOutput, PlayRequest, PlayResponse, PlayResult } from '../../../../../src/nexus/api/weave-play-wire';
import type { CanvasGraph } from './graph-canvas-model';

/** Default edge-scenario count of «엣지 N» — mirrors `graphs/policies/weave-play.yaml` (the door clamps the real bound). */
export const DEFAULT_EDGE_COUNT = 12;
export const DEFAULT_EDGE_SEED = 1;

export type PlayPhase =
  | { kind: 'idle' }
  | { kind: 'playing'; request: PlayRequest }
  | { kind: 'done' | 'failed' | 'paused' | 'needs-human'; result: PlayResult; edges: EdgeReport | null }
  | { kind: 'refused'; error: string; lines: readonly string[] };

/** Pure: the phase a door answer puts the Play in. */
export function phaseOf(response: PlayResponse): PlayPhase {
  if (!response.ok) return { kind: 'refused', error: response.error, lines: response.lines ?? [] };
  return { kind: response.play.status, result: response.play, edges: response.edges ?? null };
}

/** Pure: the phase's result (any settled phase) — the panel reads it. */
export function resultOf(phase: PlayPhase): PlayResult | null {
  return 'result' in phase ? phase.result : null;
}

export interface PlayIntent {
  readonly graphId: string;
  /** The canvas YAML — always sent, so the Play is of what is drawn. */
  readonly yaml: string;
  readonly set: string;
  /** ⏭ 여기부터 — start AT this node. */
  readonly from?: string | null;
  /** A past Play whose outputs feed the nodes upstream of `from`. */
  readonly recordedPlayId?: string | null;
  /** ⏸ 여기서 멈춤 — pause BEFORE this node. */
  readonly stopBefore?: string | null;
  /** «엣지 N» — run N edge scenarios from this seed too. */
  readonly edges?: { readonly count: number; readonly seed: number } | null;
}

/** Pure: the PlayRequest for ▶ / ⏭ / ⏸ / 엣지 N. The universe is always sim (M0). The canvas text always travels as `yaml`
 *  (the door takes a weave v2 or a run-graph IR as is): what is played is what is drawn — saved or not, whichever store
 *  the saved copy lives in. */
export function playRequest(intent: PlayIntent): PlayRequest {
  return {
    universe: 'sim',
    set: intent.set,
    ...(intent.yaml.trim() ? { yaml: intent.yaml } : {}),
    ...(intent.from ? { from: intent.from } : {}),
    ...(intent.from && intent.recordedPlayId ? { recordedPlayId: intent.recordedPlayId } : {}),
    ...(intent.stopBefore ? { stopBefore: intent.stopBefore } : {}),
    ...(intent.edges && intent.edges.count > 0 ? { edges: { count: Math.floor(intent.edges.count), seed: Math.floor(intent.edges.seed) } } : {}),
  };
}

// ── live edit (paused node · sim only) ─────────────────────────────────────────────────────────────

export interface LiveEditDraft {
  readonly node: string;
  /** The node's `with:` as the Play saw it — the door's `pausedWith` when sent; else graph `with` ⊕ the set's `vars`. */
  readonly base: Readonly<Record<string, unknown>>;
  /** Edited values as typed (text) — `valueOf` reads them back. */
  readonly values: Readonly<Record<string, string>>;
  readonly why: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Pure: a value shown in an edit box — strings as is, everything else as JSON. */
export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value) ?? '';
}

/** Pure: a typed value read back. A key whose value was a string stays a string (no «"true"» → true drift); otherwise
 *  JSON when it parses (numbers · booleans · lists), else the text itself. */
export function valueOf(text: string, base?: unknown): unknown {
  if (typeof base === 'string') return text;
  const trimmed = text.trim();
  if (trimmed === '') return '';
  try { return JSON.parse(trimmed) as unknown; } catch { return text; }
}

/** Pure: the draft for the paused node, or null when the Play is not paused. */
export function liveEditDraft(result: PlayResult, graph: CanvasGraph | null, set: PlayAssumptionSet | null): LiveEditDraft | null {
  if (result.status !== 'paused' || !result.pausedAt) return null;
  const node = result.pausedAt;
  const declared = graph?.nodes.find((n) => n.id === node)?.extra?.with;
  const base = isRecord(result.pausedWith) ? { ...result.pausedWith }
    : { ...(isRecord(declared) ? declared : {}), ...(set?.vars?.[node] ?? {}) };
  return { node, base, values: Object.fromEntries(Object.entries(base).map(([key, value]) => [key, textOf(value)])), why: '' };
}

/** Pure: the keys whose typed value differs from the base (only those go into the override). */
export function changedWith(draft: LiveEditDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, text] of Object.entries(draft.values)) {
    const had = Object.hasOwn(draft.base, key);
    // An untouched box is never an override — compare the text as shown, not a re-parse of it.
    if (had && text === textOf(draft.base[key])) continue;
    if (!had && text.trim() === '') continue;
    out[key] = valueOf(text, draft.base[key]);
  }
  return out;
}

/** Pure: «바꾸고 이어 돌리기» — continue the same playId with the edit on the paused node (null when nothing changed).
 *  `yaml` = the text the paused Play was started with (the door refuses a continue on another version of the graph). */
export function continueRequest(result: PlayResult, draft: LiveEditDraft, set: string, yaml?: string | null): PlayRequest | null {
  const changed = changedWith(draft);
  if (Object.keys(changed).length === 0) return null;
  return {
    universe: 'sim', set, ...(yaml && yaml.trim() ? { yaml } : {}), continuePlayId: result.playId,
    override: { node: draft.node, with: changed, ...(draft.why.trim() ? { why: draft.why.trim() } : {}) },
  };
}

// ── overlay (badges come from run-overlay.ts only) ─────────────────────────────────────────────────

/** Pure: the Play as the overlay's ledger — steps pass through untouched; the graph hash pins the version. */
export function overlayLedgerOf(result: PlayResult): RunOverlayLedger {
  return {
    runId: result.runId, graphId: result.graphId, graphVersion: result.graphHash || null,
    status: result.status === 'needs-human' ? 'awaiting-approval' : result.status, steps: result.steps,
  };
}

export function playOverlay(result: PlayResult, uptoSeq?: number): RunOverlay {
  return runOverlay(overlayLedgerOf(result), uptoSeq === undefined ? {} : { uptoSeq });
}

const CANVAS_STATUS: Record<OverlayNodeState, NodeRunStatus | null> = {
  waiting: null, running: 'running', done: 'done', rework: 'running', 'needs-human': 'awaiting_approval', failed: 'failed', skipped: 'skipped',
};

/** Pure: the overlay's node states in the canvas's colour words (the same `onRunStatus` path as «데모 실행»).
 *  A paused Play marks its breakpoint node «승인 대기» — it waits for a person's «이어 돌리기». */
export function canvasStatusOf(result: PlayResult): Record<string, NodeRunStatus> {
  const overlay = playOverlay(result);
  const out: Record<string, NodeRunStatus> = {};
  for (const badge of Object.values(overlay.nodes)) {
    const status = CANVAS_STATUS[badge.state];
    if (status) out[badge.node] = status;
  }
  if (result.status === 'paused' && result.pausedAt) out[result.pausedAt] = 'awaiting_approval';
  return out;
}

// ── edge table ─────────────────────────────────────────────────────────────────────────────────────

/** Pure: failures first, then by axis, then by id — the row to look at is on top. */
export function edgeRowsSorted(report: EdgeReport): EdgeRow[] {
  return [...report.rows].sort((a, b) => Number(a.pass) - Number(b.pass) || a.axis.localeCompare(b.axis) || a.id.localeCompare(b.id));
}

/** Pure: «11/12 · 92%». */
export function passRateText(report: EdgeReport): string {
  const pct = report.count > 0 ? Math.round((report.passed / report.count) * 100) : 0;
  return `${report.passed}/${report.count} · ${pct}%`;
}

export const INVARIANT_LABELS: ReadonlyArray<{ key: keyof EdgeRow['invariants']; label: string }> = [
  { key: 'settled', label: '끝남' },
  { key: 'visitsWithinCap', label: '방문 한도' },
  { key: 'effectsOnce', label: '효과 한 번' },
];

// ── output widget ──────────────────────────────────────────────────────────────────────────────────

export type OutputTab = PlayOutput['kind'];
export const OUTPUT_TAB_ORDER: readonly OutputTab[] = ['web', 'terminal', 'design', 'message', 'json'];
export const OUTPUT_TAB_LABEL: Record<OutputTab, string> = { web: '웹', terminal: '터미널', design: '디자인', message: '메시지', json: 'JSON' };

/** Pure: an output's tab — an unknown kind is shown as JSON rather than dropped. */
export function tabOf(output: PlayOutput): OutputTab {
  return (OUTPUT_TAB_ORDER as readonly string[]).includes(output.kind) ? output.kind : 'json';
}

/** Pure: the tabs that have something, in the fixed order. */
export function outputTabs(outputs: readonly PlayOutput[]): OutputTab[] {
  const present = new Set(outputs.map(tabOf));
  return OUTPUT_TAB_ORDER.filter((tab) => present.has(tab));
}

/** Pure: keep the user's tab when it still has outputs; else the first tab that does. */
export function pickOutputTab(outputs: readonly PlayOutput[], preferred: OutputTab | null): OutputTab | null {
  const tabs = outputTabs(outputs);
  return preferred && tabs.includes(preferred) ? preferred : tabs[0] ?? null;
}

/** Pure: a design output is an image when its body is an image URL / data URL; else a reference card. */
export function designImageSrc(body: string): string | null {
  const text = body.trim();
  if (/^data:image\//.test(text)) return text;
  if (/^https?:\/\/\S+\.(png|jpe?g|gif|webp|svg)(\?\S*)?$/i.test(text)) return text;
  return null;
}

// ── assumption sets ────────────────────────────────────────────────────────────────────────────────

/** Pure: the set's YAML (read-only preview). */
export function setYaml(set: PlayAssumptionSet): string {
  return stringifyYaml(set);
}

/** Pure: how many lines differ between two sets' YAML (a multiset line diff — enough for «차이 N 줄»). */
export function setDiffLines(a: PlayAssumptionSet, b: PlayAssumptionSet): number {
  const left = setYaml({ ...a, name: '' }).split('\n').filter(Boolean);
  const right = setYaml({ ...b, name: '' }).split('\n').filter(Boolean);
  const counts = new Map<string, number>();
  for (const line of left) counts.set(line, (counts.get(line) ?? 0) + 1);
  let common = 0;
  for (const line of right) {
    const n = counts.get(line) ?? 0;
    if (n > 0) { common++; counts.set(line, n - 1); }
  }
  return left.length + right.length - 2 * common;
}

/** Pure: a YAML text back into a set (used by tests and the read-only preview round trip). */
export function parseSetYaml(text: string): PlayAssumptionSet | null {
  const value: unknown = parseYaml(text);
  return isRecord(value) && typeof value.name === 'string' ? value as unknown as PlayAssumptionSet : null;
}

// ── status line ────────────────────────────────────────────────────────────────────────────────────

const STATUS_WORD: Record<PlayResult['status'], string> = { done: '끝남', failed: '실패', paused: '멈춤', 'needs-human': '사람 확인 대기' };

/** Pure: «플레이 · sim · 기본 · 끝남 · 노드 4 · 0원» (from / paused node named when present). */
export function playStatusLine(phase: PlayPhase): string {
  switch (phase.kind) {
    case 'idle': return '';
    case 'playing': return `플레이 · sim · ${phase.request.set ?? ''} · 도는 중${phase.request.from ? ` · ${phase.request.from} 부터` : ''}`;
    case 'refused': return `플레이 거절 — ${phase.error}`;
    default: {
      const r = phase.result;
      const visited = new Set(r.steps.flatMap((s) => (s.type === 'node-enter' ? [s.node] : []))).size;
      return [
        `플레이 · ${r.universe} · ${r.set}`,
        STATUS_WORD[r.status] + (r.status === 'paused' && r.pausedAt ? ` ${r.pausedAt} 앞` : ''),
        r.from ? `${r.from} 부터` : null,
        `노드 ${visited}`,
        r.costUsd === 0 ? '0원' : `$${r.costUsd}`,
      ].filter(Boolean).join(' · ');
    }
  }
}

// ── session (lifted into GraphEditor · shared by the toolbar control and the result panel) ────────

export interface WeavePlaySession {
  readonly graphId: string;
  /** Bumped every time the canvas opens a graph (A → B → A is three epochs) — a late answer from an older epoch is dropped. */
  readonly epoch: number;
  readonly phase: PlayPhase;
  /** The assumption sets (GET …/play/assumptions — the built-in «기본» when none stored or unreadable). */
  readonly doc: PlayAssumptionsDoc | null;
  readonly docError: string | null;
  readonly set: string;
  /** The node ⏭/⏸ act on (the toolbar's node picker). */
  readonly target: string;
  readonly edgeCount: number;
  readonly edgeSeed: number;
  /** An edge row's Play painted on the canvas instead of the main Play (null = the main Play). */
  readonly shown: PlayResult | null;
  /** The graph text the last Play was started with — a continue sends the same text. */
  readonly playedYaml: string | null;
}

export function emptySession(graphId: string, epoch = 0): WeavePlaySession {
  return { graphId, epoch, phase: { kind: 'idle' }, doc: null, docError: null, set: '', target: '', edgeCount: DEFAULT_EDGE_COUNT, edgeSeed: DEFAULT_EDGE_SEED, shown: null, playedYaml: null };
}

/** Pure: the set the session plays with — the chosen one, else the doc default, else the first. */
export function activeSet(session: Pick<WeavePlaySession, 'doc' | 'set'>): PlayAssumptionSet | null {
  const sets = session.doc?.sets ?? [];
  return sets.find((s) => s.name === session.set) ?? sets.find((s) => s.name === session.doc?.default) ?? sets[0] ?? null;
}

/** Pure: Elan / organ nodes are played by Elan Sim (src/ux-sim/elan-sim · M2 here) — in M0 the panel only marks them
 *  «엘란 시뮬 미연결» next to their output. Matched on the node kind (`elan` · `organ` · `elan.*` · `organ.*`). */
export function elanSimUnlinked(graph: CanvasGraph | null, node: string): boolean {
  const kind = graph?.nodes.find((n) => n.id === node)?.kind ?? '';
  return /^(elan|organ)($|[.:/-])/.test(kind);
}

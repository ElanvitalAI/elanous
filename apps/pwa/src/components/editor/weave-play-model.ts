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
import { outcomeState, runOverlay, type OverlayNodeState, type RunOverlay, type RunOverlayLedger } from '../workflows/run-overlay';
import type { RunStep } from '../../../../../src/self-implement/run-step-types';

/** Failed nodes in the current ledger state and their earliest recorded failure reason. */
export function failedPlaySteps(steps: readonly RunStep[]): { node: string; reason: string | null }[] {
  const nodes = new Map<string, { failed: boolean; reason: string | null }>();
  for (const step of [...steps].sort((a, b) => a.seq - b.seq)) {
    if (step.type !== 'node-exit') continue;
    const failed = outcomeState(step.outcome) === 'failed';
    const prior = nodes.get(step.node);
    const reason = prior?.reason ?? (failed && step.reason?.trim() ? step.reason : null);
    nodes.set(step.node, { failed, reason });
  }
  return [...nodes].filter(([, value]) => value.failed).map(([node, value]) => ({ node, reason: value.reason }));
}
import type { NodeRunStatus } from '../workflows/run-status-helpers';
import type { EdgeReport, EdgeRow, PlayAbResponse, PlayAssumptionSet, PlayAssumptionsDoc, PlayOutput, PlayRequest, PlayResponse, PlayResult } from '../../../../../src/nexus/api/weave-play-wire';
import weavePlayPolicyPack from '../../../../../graphs/policies/weave-play.yaml';
import { canvasHref } from '../../lib/design/board-flow-view';
import { addNode, type CanvasFlow, type CanvasGraph, type CanvasNode } from './graph-canvas-model';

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
  readonly chaosCards?: PlayRequest['chaosCards'];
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
    ...(intent.chaosCards ? { chaosCards: intent.chaosCards } : {}),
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
  waiting: null, blocked: 'blocked', running: 'running', done: 'done', rework: 'running', 'needs-human': 'awaiting_approval', failed: 'failed', skipped: 'skipped',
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


// ── web output (sandbox iframe · three sizes · scripts never run) ─────────────────────────────────

export interface WebPreviewSize {
  readonly id: string;
  readonly widthPx: number;
  readonly heightPx: number;
}

const positiveInt = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`weave-play policy: ${field} must be a positive integer`);
  return value;
};

/** Phone · tablet · desktop frames from `graphs/policies/weave-play.yaml` `sim.web_sizes` (webpack text or bun document). */
export function parseWebPreviewSizes(raw: unknown): readonly WebPreviewSize[] {
  const doc = (typeof raw === 'string' ? parseYaml(raw) : raw) as { version?: unknown; sim?: { web_sizes?: unknown } } | null;
  const rows = doc?.sim?.web_sizes;
  if (!doc || doc.version !== 1 || !Array.isArray(rows) || rows.length < 3) throw new Error('weave-play policy: sim.web_sizes must list phone, tablet and desktop');
  const seen = new Set<string>();
  return rows.map((row, i) => {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id.trim()) throw new Error(`weave-play policy: sim.web_sizes[${i}].id must be a non-empty string`);
    if (seen.has(row.id)) throw new Error(`weave-play policy: sim.web_sizes id ${row.id} is repeated`);
    seen.add(row.id);
    return { id: row.id, widthPx: positiveInt(row.width_px, `sim.web_sizes[${i}].width_px`), heightPx: positiveInt(row.height_px, `sim.web_sizes[${i}].height_px`) };
  });
}

/** The three sizes the web output is drawn at. Read once from the policy pack — no size literal in this module. */
export const WEB_PREVIEW_SIZES: readonly WebPreviewSize[] = parseWebPreviewSizes(weavePlayPolicyPack);

export interface WebSandboxFrame {
  readonly sandbox: '';
  /** HTML with every script element removed — the iframe also has an empty sandbox, so nothing runs. */
  readonly srcdoc: string;
  readonly sizes: readonly WebPreviewSize[];
  /** How many `<script` openings the source had (the scene's «실행 0» count starts here). */
  readonly scriptsRemoved: number;
}

/** Pure: a web output as one script-less sandbox document shown at every policy size. */
export function webSandboxFrame(body: string, sizes: readonly WebPreviewSize[] = WEB_PREVIEW_SIZES): WebSandboxFrame {
  const scriptsRemoved = body.match(/<script\b/gi)?.length ?? 0;
  const srcdoc = body.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<script\b[^>]*\/?>/gi, '');
  return { sandbox: '', srcdoc, sizes, scriptsRemoved };
}

/** Pure: wrap text to the pane. A single cell wider than the pane is the only thing that can overflow (widget-sim fit). */
function wrapCells(text: string, width: number): string[] {
  if (width < 1) return [text];
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += width) lines.push(text.slice(i, i + width));
  return lines.length ? lines : [''];
}

/** Pure: the frame as widget-sim lines — size rows, then the static document. Same model → same lines (stable · still). */
export function renderWebPreview(frame: WebSandboxFrame, width: number): readonly string[] {
  const head = frame.sizes.map((size) => `${size.id} ${size.widthPx}x${size.heightPx}`).join(' · ');
  const body = frame.srcdoc.replace(/\s+/g, ' ').trim();
  return [...wrapCells(`sandbox ${frame.sizes.length} · scripts 0`, width), ...wrapCells(head, width), ...wrapCells(body, width)];
}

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
  if (/^data:image\/(?:png|jpeg|gif|webp|svg\+xml)[;,]/i.test(text)) return text;
  if (/^https?:\/\/\S+\.(png|jpe?g|gif|webp|svg)(\?\S*)?$/i.test(text)) return text;
  return null;
}

/** Project the recorded reference onto the existing canvas route. Old Play receipts keep their image bodies. */
export function designOutputView(output: PlayOutput) {
  const ref = output.design;
  const mediaRef = ref?.mediaRef?.trim();
  const boardId = ref?.boardId?.trim();
  const frameId = ref?.frameId?.trim();
  const projectId = ref?.projectId?.trim() || undefined;
  // Relative artifact keys select the saved frame. Never treat an unsafe URL as a key.
  let src = ref ? null : designImageSrc(output.body);
  if (mediaRef && /^(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(mediaRef)) {
    if (/^data:/i.test(mediaRef)) src = designImageSrc(mediaRef);
    else if (/^https?:\/\/[^\s/\\]/i.test(mediaRef)) {
      try {
        const url = new URL(mediaRef);
        if (!url.username && !url.password) src = mediaRef;
      } catch { /* malformed provider URL */ }
    }
    if (!src) return { src: null, target: null, href: null, reason: '시안 이미지 주소를 사용할 수 없음' };
  }
  const target = mediaRef && boardId && frameId ? { boardId, frameId, projectId } : null;
  return {
    src,
    target,
    href: target ? canvasHref(target.boardId, target.frameId, target.projectId) : null,
    reason: !ref && src ? null
      : !mediaRef ? ref?.reason?.trim() || 'mediaRef 없음'
      : !target ? '디자인 보드 또는 프레임 참조 없음' : null,
  };
}

// ── terminal output (WEAVE-PLAY-OUTPUT-TERMINAL · WEAVE-PLAY.md §7: ANSI 제거 · 고정폭 · 끝 N줄 · [전체]) ──────────────

export interface WeavePlayOutputPolicy {
  /** Terminal output: how many last lines show before [전체] (`sim.terminal_tail_lines`). */
  readonly terminalTailLines: number;
}

/** Pure: the output-widget slice of `graphs/policies/weave-play.yaml` — fail closed on anything malformed. */
export function parseWeavePlayOutputPolicy(raw: unknown): WeavePlayOutputPolicy {
  const doc: unknown = typeof raw === 'string' ? parseYaml(raw) : raw;
  if (!isRecord(doc) || doc.version !== 1) throw new Error('weave-play.yaml: version must be 1');
  const sim = doc.sim;
  if (!isRecord(sim)) throw new Error('weave-play.yaml: sim must be a mapping');
  const tail = sim.terminal_tail_lines;
  if (typeof tail !== 'number' || !Number.isInteger(tail) || tail < 1) throw new Error('weave-play.yaml: sim.terminal_tail_lines must be an integer ≥ 1');
  return { terminalTailLines: tail };
}

/** The one line an empty terminal output shows (E1). */
export const TERMINAL_EMPTY_LINE = 'No output';

// CSI (colour · cursor · erase) · OSC (title · hyperlink, BEL or ST terminated) · other two-byte ESC sequences.
const ANSI_PATTERN = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** Pure: terminal text as a person sees it — escape sequences removed; CRLF → LF; a lone CR (progress redraw) keeps
 *  only what was written after it on that line. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '').replace(/\r\n/g, '\n').split('\n')
    .map((line) => (line.includes('\r') ? line.slice(line.lastIndexOf('\r') + 1) : line)).join('\n');
}

export interface TerminalView {
  /** The lines drawn (monospace): the last `tail` lines, every line when expanded, or [«No output»]. */
  readonly lines: readonly string[];
  /** Real output lines (excluding the final line terminator) — 0 when empty. */
  readonly total: number;
  /** Lines above the tail not drawn right now. */
  readonly hidden: number;
  /** [전체] is offered (the output is longer than the tail). */
  readonly canExpand: boolean;
  readonly empty: boolean;
  /** The whole ANSI-stripped text ([전체] · copy). */
  readonly full: string;
}

/** Pure: a terminal output as drawn — `tail` comes from the policy (`WEAVE_PLAY_OUTPUT_POLICY.terminalTailLines`). */
export function terminalView(body: string, tail: number, expanded = false): TerminalView {
  const full = stripAnsi(body);
  if (full.trim() === '') {
    return { lines: [TERMINAL_EMPTY_LINE], total: 0, hidden: 0, canExpand: false, empty: true, full: '' };
  }
  const all = full.replace(/\n$/, '').split('\n');
  const keep = Math.max(1, Math.floor(tail));
  const canExpand = all.length > keep;
  const lines = expanded || !canExpand ? all : all.slice(-keep);
  return { lines, total: all.length, hidden: all.length - lines.length, canExpand, empty: false, full };
}

/** The Workbench terminal cell (view@1 panel in terminal mode) — the same view as the Play panel, one adapter, no new
 *  widget contract (WEAVE-PLAY.md §7 «어댑터 하나씩»). */
export interface TerminalWorkbenchCell {
  readonly surface: 'workbench.terminal';
  readonly node: string;
  readonly title: string;
  readonly monospace: true;
  readonly view: TerminalView;
}

export function terminalWorkbenchCell(output: PlayOutput, tail: number, expanded = false): TerminalWorkbenchCell {
  return { surface: 'workbench.terminal', node: output.node, title: output.title, monospace: true, view: terminalView(output.body, tail, expanded) };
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
  readonly abReceipt?: PlayAbResponse;
  readonly comparison?: readonly { set: string; response: PlayResponse }[];
  readonly graphId: string;
  /** Bumped every time the canvas opens a graph (A → B → A is three epochs) — a late answer from an older epoch is dropped. */
  readonly epoch: number;
  readonly phase: PlayPhase;
  readonly chaosTimeline?: NonNullable<PlayResult['chaos']>;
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

// ── screen action node (RTCU-WEAVE-PLAY-NODE · REALTIME-COMPUTER-USE §3e) ─────────────────────────
//
// S: the `computer-use` capability (RTCU-CAPABILITY-ADAPTER) runs in graphs, but the weave palette had no card for it.
// C: ▶ Play is the daemon's sim Play (src/graph-v2/play) — it replays a recorded brain through the real adapter and returns
//    the plan as outputs (contract `computer-use.run@1`); the canvas must not invent a plan of its own.
// Q: what does the palette drop, and how does the panel read a screen-action result?
// A: one card over the existing `capability` kind (no new kind) · badges read off the Play outputs · the live run stays
//    locked (Play is sim only; a live run needs a person's approval first).
//
// 세 얼굴: 관측 = the outputs' «계획 미리보기» titles ⊕ the badge / 판단 근거 = only the Play outputs of the contract /
//          수복과 인계 = «녹화 없음» = pending (record it or change target_app) · the live button names why it is locked.

export const SCREEN_ACTION_CAPABILITY = 'computer-use.run@1';
export const SCREEN_ACTION_LABEL = '화면 행동';
export const PLAN_PREVIEW_LABEL = '계획 미리보기';

export interface ScreenActionCard {
  readonly label: typeof SCREEN_ACTION_LABEL;
  /** The node kind the card drops — the existing generic capability kind, never a new palette kind. */
  readonly kind: 'capability';
  readonly requires: typeof SCREEN_ACTION_CAPABILITY;
  readonly description: string;
}

/** Pure: the «화면 행동» card, offered only where the palette already has the generic `capability` kind. */
export function screenActionCard(palette: readonly { readonly kind: string }[]): ScreenActionCard | null {
  if (!palette.some((entry) => entry.kind === 'capability')) return null;
  return {
    label: SCREEN_ACTION_LABEL, kind: 'capability', requires: SCREEN_ACTION_CAPABILITY,
    description: '화면을 보고 누를 계획 — ▶ Play 는 녹화 재생 dry-run(계획 미리보기 · 토큰 0 · 입력 0)',
  };
}

/** Pure: drop the card — a capability node requiring the contract, with the capability input to fill (goal · target_app). */
export function addScreenActionNode(graph: CanvasGraph, card: ScreenActionCard, place: { x?: number; y?: number; flow?: CanvasFlow } = {}): { graph: CanvasGraph; id: string } {
  const added = addNode(graph, { kind: card.kind, recipe: 'none', ...place });
  const extra = { requires: card.requires, input: { goal: '', target_app: '' } };
  return { id: added.id, graph: { ...added.graph, nodes: added.graph.nodes.map((node) => node.id === added.id ? { ...node, extra } : node) } };
}

/** Pure: a canvas node is a screen action when it requires the contract (IR `capability` or the v2 `computer-use` type). */
export function isScreenActionNode(node: CanvasNode): boolean {
  return node.kind === 'computer-use' || (node.kind === 'capability' && node.extra?.requires === SCREEN_ACTION_CAPABILITY);
}

export type ScreenActionBadge = 'pending' | 'plan-preview' | 'refused';
export const SCREEN_ACTION_BADGE_LABEL: Record<ScreenActionBadge, string> = { pending: '녹화 없음', 'plan-preview': PLAN_PREVIEW_LABEL, refused: '녹화 거절' };

/** Pure: one screen-action output's badge — a command-line/frame output is a plan preview; a JSON card names its badge. */
export function screenActionBadgeOf(output: PlayOutput): ScreenActionBadge | null {
  if (output.contract !== SCREEN_ACTION_CAPABILITY) return null;
  if (output.kind !== 'json') return 'plan-preview';
  try {
    const badge = (JSON.parse(output.body) as { badge?: unknown }).badge;
    return badge === 'pending' ? 'pending' : 'refused';
  } catch { return 'refused'; }
}

/** Pure: node → badge for every screen-action node the Play answered. */
export function screenActionBadges(result: PlayResult): Record<string, ScreenActionBadge> {
  const out: Record<string, ScreenActionBadge> = {};
  for (const output of result.outputs) {
    const badge = screenActionBadgeOf(output);
    if (badge && out[output.node] !== 'plan-preview') out[output.node] = badge;
  }
  return out;
}

/** Pure: the «live 실행» button — always locked from the canvas: Play is sim only and a live screen run needs a person's
 *  approval first (no approval door yet). The reason says which. */
export function liveRunGate(badge: ScreenActionBadge): { readonly locked: true; readonly reason: string } {
  return { locked: true, reason: badge === 'plan-preview' ? '사람 승인 전 잠김' : `${SCREEN_ACTION_BADGE_LABEL[badge]} — 계획 미리보기가 먼저` };
}

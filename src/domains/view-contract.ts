// 대표 12-09 17:5x — `view@1`: a big screen opened as a tab in the desktop's top-right tab row (apart from the small
// chat-card@1 widget). A widget can open one (`opens: { view, params }` on chat-card@1) and the tab row can open one
// directly; the same (view, params) focuses the open tab instead of a second one. First view = graph-run: a graph
// runner run (release graph · land graph · harness run · a user's own YAML automation) as nodes and edges with each
// node's state, current position, time taken and last output line; a failed node drills down to its log.
// Adapter here: the release graph from its existing CLI JSON (`eln release graph plan|status <v> --json`), pure.
import type { ChatCardStringKey } from './chat-card';

export const VIEW_CONTRACT = 'view@1' as const;
export type ViewKind = 'office' | 'rtcu-replay' | 'fleet' | 'graph-run' | 'table' | 'timeline' | 'html' | 'browser' | 'feed' | 'stock' | 'market' | 'screener';
export type ViewLive = 'poll' | 'sse';
export type ViewDrill = 'log' | 'node' | 'pr' | 'open';
export interface ViewDecl {
  kind: ViewKind;
  version: 1;
  title: ChatCardStringKey;
  /** Adapter ids (first = default for every user). */
  sources: string[];
  live: ViewLive[];
  /** Zero delegates refresh timing to the source freshness boundary (Fleet registry). */
  refreshSec: number;
  drill: ViewDrill[];
  /** Params a caller must pass (e.g. graph-run: graph · run). */
  params: string[];
}

export const VIEW_REGISTRY: readonly ViewDecl[] = [
  { kind: 'rtcu-replay', version: 1, title: 'view.rtcu-replay.title', sources: ['rtcu-output-card'],
    live: [], refreshSec: 0, drill: [], params: ['graph', 'run', 'node'] },
  { kind: 'office', version: 1, title: 'view.office.title', sources: ['host-registry', 'office-jobs'], live: ['poll'], refreshSec: 60, drill: ['open'], params: [] },
  { kind: 'fleet', version: 1, title: 'view.fleet.title', sources: ['worker-registry'], live: ['poll'], refreshSec: 0, drill: [], params: [] },
  { kind: 'graph-run', version: 1, title: 'view.graph-run.title', sources: ['graph-runs', 'release-graph', 'land-graph', 'harness-run'],
    live: ['sse', 'poll'], refreshSec: 15, drill: ['log', 'node'], params: ['graph', 'run'] },
  { kind: 'table', version: 1, title: 'card.sheet.title', sources: ['answer-text', 'daemon-tool'], live: ['poll'], refreshSec: 60, drill: ['open'], params: [] },
  { kind: 'timeline', version: 1, title: 'card.status-list.title', sources: ['daemon-tool'], live: ['poll'], refreshSec: 60, drill: ['open'], params: [] },
  // One built-in browser (one session, the agent drives the same window) in three seats: a tab, a grid tile
  // (placement view 'card' in the dashboard zone), or a preview over the chat column the user promotes by dragging.
  { kind: 'browser', version: 1, title: 'view.browser.title', sources: ['browser'], live: ['poll'], refreshSec: 60, drill: ['open'], params: ['href'] },
  // News / social / filings timeline (item: source · time · title · one-line summary · related symbols · sentiment).
  { kind: 'feed', version: 1, title: 'view.feed.title', sources: ['news', 'social', 'filings'], live: ['sse', 'poll'], refreshSec: 60, drill: ['open'], params: ['filter'] },
  // Stock family (VIEW-STOCK-SPEC-1209 · prototype stock-view-1209): indicators are computed by the view from raw OHLCV, so the
  // values stay the same whichever market-data adapter feeds it. A linkGroup change retargets every view/widget in the group.
  { kind: 'stock', version: 1, title: 'view.stock.title', sources: ['market-data', 'kr-market'], live: ['poll'], refreshSec: 300, drill: ['open', 'node'], params: ['tickers'] },
  { kind: 'market', version: 1, title: 'view.market.title', sources: ['market-data', 'kr-market', 'cross-asset'], live: ['poll'], refreshSec: 300, drill: ['open', 'node'], params: [] },
  { kind: 'screener', version: 1, title: 'view.screener.title', sources: ['universe', 'market-data', 'kr-market'], live: ['poll'], refreshSec: 3600, drill: ['open'], params: ['universe'] },
  { kind: 'html', version: 1, title: 'card.html.title', sources: ['answer-text'], live: ['poll'], refreshSec: 300, drill: ['open'], params: ['href'] },
];

/** What a widget/tab asks to open. */
export interface ViewOpen { view: ViewKind; params: Record<string, string | number | string[]> }

export function viewDecl(kind: string): ViewDecl | undefined { return VIEW_REGISTRY.find(v => v.kind === kind); }

const isNonEmptyParam = (x: unknown): boolean =>
  (typeof x === 'string' && x.trim().length > 0)
  || (typeof x === 'number' && Number.isFinite(x))
  || (Array.isArray(x) && x.length > 0 && x.every(y => typeof y === 'string' && y.trim().length > 0));

/** Problems with an `opens` target ([] = fine): a known view and every required param, primitives only. */
export function viewOpenErrors(o: unknown): string[] {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return ['opens'];
  const v = o as Record<string, unknown>; const decl = typeof v.view === 'string' ? viewDecl(v.view) : undefined;
  if (!decl) return ['opens.view'];
  const p = v.params;
  if (!p || typeof p !== 'object' || Array.isArray(p) || !Object.values(p).every(x => typeof x === 'string' || (typeof x === 'number' && Number.isFinite(x)) || (Array.isArray(x) && x.every(y => typeof y === 'string')))) return ['opens.params'];
  const rec = p as Record<string, unknown>;
  if (decl.kind === 'graph-run' && 'runId' in rec) {
    return isNonEmptyParam(rec.runId) ? [] : ['opens.params: runId'];
  }
  const missing = decl.params.filter(k => !(k in rec) || !isNonEmptyParam(rec[k]));
  return missing.length ? [`opens.params: ${missing.join(',')}`] : [];
}

/** Format `viewOpenErrors` as a single plain line (never throws, never multi-line). */
export function formatViewOpenError(errors: readonly string[]): string {
  const detail = errors.map(e => String(e).replace(/[\r\n]+/g, ' ').trim()).filter(Boolean).join('; ');
  return detail ? `Cannot open view: ${detail}` : 'Cannot open view: invalid target';
}

/** The tab identity: same view + same params (any order) → the same tab (focus, not a second tab). */
export function viewTabKey(o: ViewOpen): string {
  return `${o.view}?${Object.keys(o.params).sort().map(k => `${k}=${encodeURIComponent(String(o.params[k]))}`).join('&')}`;
}

export interface ViewTab {
  key: string;
  open: ViewOpen;
  title: ChatCardStringKey;
}

export interface ViewTabState {
  tabs: readonly ViewTab[];
  activeKey: string | null;
}

export type OpenViewTabResult =
  | { ok: true; key: string; created: boolean; state: ViewTabState }
  | { ok: false; errors: string[]; errorLine: string; state: ViewTabState };

export function emptyViewTabState(): ViewTabState {
  return { tabs: [], activeKey: null };
}

/** Open or focus a center view tab by `viewTabKey`; invalid inputs never throw and leave tabs unchanged. */
export function openViewTab(state: ViewTabState, candidate: unknown): OpenViewTabResult {
  const errors = viewOpenErrors(candidate);
  if (errors.length > 0) {
    return { ok: false, errors, errorLine: formatViewOpenError(errors), state };
  }
  const open = candidate as ViewOpen;
  const key = viewTabKey(open);
  if (state.tabs.some(t => t.key === key)) {
    return { ok: true, key, created: false, state: { tabs: state.tabs, activeKey: key } };
  }
  const decl = viewDecl(open.view)!;
  const tab: ViewTab = { key, open, title: decl.title };
  return { ok: true, key, created: true, state: { tabs: [...state.tabs, tab], activeKey: key } };
}

// ── graph-run ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type GraphNodeState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';
export interface GraphRunNode {
  id: string; group?: string; state: GraphNodeState;
  startedAt?: string; durationMin?: number; expectMin?: number;
  /** One plain line (last output / delta / warning count) — never the step's command (it carries paths). */
  lastLine?: string;
  /** Drill target for a failed node (a CLI the tab runs, or a log id). */
  logRef?: string;
}
export interface GraphRunView {
  view: typeof VIEW_CONTRACT; kind: 'graph-run';
  graph: string; run: string; mode?: string; done: boolean;
  nodes: GraphRunNode[]; edges: Array<[from: string, to: string]>;
  /** Running nodes, else the first waiting node whose needs are all met. */
  current: string[];
  progress: { done: number; total: number };
}

interface ReleasePlan { version: string; steps: Array<{ id: string; phase?: string; needs?: string[]; expectMin?: number }> }
interface ReleaseStatus {
  version: string; runId?: string; mode?: string; done?: boolean; hardStop?: unknown;
  rows: Array<{ step: string; status: string; graphAt?: string | null; relActual?: string | null; deltaMin?: number | null; warnings?: number }>;
}

const nodeState = (s: string): GraphNodeState => {
  const v = s.toLowerCase();
  if (v === 'done' || v === 'ok' || v === 'marked') return 'done';
  if (v === 'running' || v === 'started') return 'running';
  if (v === 'failed' || v === 'fail' || v === 'error' || v === 'stopped') return 'failed';
  if (v === 'skipped' || v === 'skip') return 'skipped';
  return 'waiting';
};

/** `eln release graph plan <v> --json` (needs → edges) ⊕ `eln release graph status <v> --json` (states) → graph-run view. */
export function graphRunFromRelease(plan: ReleasePlan, status: ReleaseStatus | null, elnBin = 'eln'): GraphRunView {
  const rows = new Map((status?.rows ?? []).map(r => [r.step, r] as const));
  const nodes: GraphRunNode[] = plan.steps.map(s => {
    const r = rows.get(s.id); const state = r ? nodeState(r.status) : 'waiting';
    const line = [r?.deltaMin != null ? `Δ ${r.deltaMin} min` : '', r?.warnings ? `${r.warnings} warning(s)` : ''].filter(Boolean).join(' · ');
    return { id: s.id, ...(s.phase ? { group: s.phase } : {}), state, ...(s.expectMin != null ? { expectMin: s.expectMin } : {}),
      ...(r?.graphAt ? { startedAt: r.graphAt } : {}),
      ...(r?.graphAt && r.relActual ? { durationMin: Math.max(0, Math.round((Date.parse(r.relActual) - Date.parse(r.graphAt)) / 60_000)) } : {}),
      ...(line ? { lastLine: line } : {}),
      ...(state === 'failed' ? { logRef: `${elnBin} release graph status ${plan.version}` } : {}) };
  });
  const edges = plan.steps.flatMap(s => (s.needs ?? []).map(n => [n, s.id] as [string, string]));
  const byId = new Map(nodes.map(n => [n.id, n] as const));
  const running = nodes.filter(n => n.state === 'running').map(n => n.id);
  const ready = nodes.filter(n => n.state === 'waiting' && (plan.steps.find(s => s.id === n.id)?.needs ?? [])
    .every(d => ['done', 'skipped'].includes(byId.get(d)?.state ?? 'waiting'))).map(n => n.id);
  return { view: VIEW_CONTRACT, kind: 'graph-run', graph: 'release', run: status?.runId ?? plan.version,
    ...(status?.mode ? { mode: status.mode } : {}), done: !!status?.done, nodes, edges,
    current: running.length ? running : ready.slice(0, 1),
    progress: { done: nodes.filter(n => n.state === 'done' || n.state === 'skipped').length, total: nodes.length } };
}

export interface GraphRunLedgerNode {
  id: string;
  state: string;
  group?: string;
  startedAt?: string;
  durationMin?: number;
  expectMin?: number;
  lastLine?: string;
  logRef?: string;
  needs?: string[];
}

export interface GraphRunLedgerFixture {
  graph?: string;
  runId: string;
  mode?: string;
  done?: boolean;
  current?: string | string[];
  nodes: GraphRunLedgerNode[];
  edges?: Array<[from: string, to: string]>;
}

/** Adapt a graph-run ledger fixture (nodes + edges/needs + states) into a `view@1` `GraphRunView` model. */
export function graphRunFromLedger(ledger: GraphRunLedgerFixture): GraphRunView {
  const nodes: GraphRunNode[] = ledger.nodes.map(n => ({
    id: n.id,
    ...(n.group ? { group: n.group } : {}),
    state: nodeState(n.state),
    ...(n.startedAt ? { startedAt: n.startedAt } : {}),
    ...(n.durationMin != null ? { durationMin: n.durationMin } : {}),
    ...(n.expectMin != null ? { expectMin: n.expectMin } : {}),
    ...(n.lastLine ? { lastLine: n.lastLine.replace(/[\r\n]+/g, ' ').trim() } : {}),
    ...(n.logRef ? { logRef: n.logRef } : {}),
  }));
  const seenEdges = new Set<string>();
  const edges: Array<[string, string]> = [];
  const addEdge = (from: string, to: string) => {
    const key = `${from}\u0000${to}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push([from, to]);
  };
  for (const [from, to] of ledger.edges ?? []) addEdge(from, to);
  for (const n of ledger.nodes) {
    for (const dep of n.needs ?? []) addEdge(dep, n.id);
  }
  const byId = new Map(nodes.map(n => [n.id, n] as const));
  const incoming = new Map<string, string[]>();
  for (const [from, to] of edges) {
    const list = incoming.get(to) ?? [];
    list.push(from);
    incoming.set(to, list);
  }
  const explicitCurrent = ledger.current === undefined
    ? []
    : (Array.isArray(ledger.current) ? ledger.current : [ledger.current]).filter(id => byId.has(id));
  const running = nodes.filter(n => n.state === 'running').map(n => n.id);
  const ready = nodes
    .filter(n => n.state === 'waiting' && (incoming.get(n.id) ?? []).every(d => ['done', 'skipped'].includes(byId.get(d)?.state ?? 'waiting')))
    .map(n => n.id);
  const current = explicitCurrent.length ? explicitCurrent : running.length ? running : ready.slice(0, 1);
  return {
    view: VIEW_CONTRACT,
    kind: 'graph-run',
    graph: ledger.graph ?? 'graph',
    run: ledger.runId,
    ...(ledger.mode ? { mode: ledger.mode } : {}),
    done: Boolean(ledger.done),
    nodes,
    edges,
    current,
    progress: { done: nodes.filter(n => n.state === 'done' || n.state === 'skipped').length, total: nodes.length },
  };
}

export function isGraphRunView(v: unknown): v is GraphRunView {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return r.view === VIEW_CONTRACT && r.kind === 'graph-run' && typeof r.run === 'string' && Array.isArray(r.nodes) && Array.isArray(r.edges) && Array.isArray(r.current);
}

export function isGraphRunLedgerFixture(v: unknown): v is GraphRunLedgerFixture {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.runId === 'string' && r.runId.trim().length > 0 && Array.isArray(r.nodes) && r.nodes.every(n => Boolean(n) && typeof n === 'object' && typeof (n as Record<string, unknown>).id === 'string' && typeof (n as Record<string, unknown>).state === 'string');
}

export interface StockBar { date: string; open: number; high: number; low: number; close: number; volume: number }
export interface StockValue { value: number | null; reason: string | null }
const stockValue = (value: number | null, needed: number): StockValue => ({ value, reason: value === null ? `insufficient data: need ${needed} bars` : null });

/** Calculate indicators from chronological, provider-normalized daily OHLCV bars. */
export function stockView(input: unknown) {
  if (!Array.isArray(input)) return { ok: false as const, error: 'Invalid OHLCV: expected an array' };
  const bars: StockBar[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { ok: false as const, error: 'Invalid OHLCV: expected a bar' };
    const b = item as StockBar;
    const date = typeof b.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? new Date(`${b.date}T00:00:00Z`) : new Date(NaN);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== b.date || (bars.length && bars[bars.length - 1]!.date >= b.date) ||
      ![b.open, b.high, b.low, b.close, b.volume].every(v => typeof v === 'number' && Number.isFinite(v)) || b.volume < 0 || b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close) || b.low > b.high) {
      return { ok: false as const, error: 'Invalid OHLCV: invalid or unordered bar' };
    }
    bars.push({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
  }
  const closes = bars.map(b => b.close);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const ma = (n: number) => stockValue(closes.length < n ? null : mean(closes.slice(-n)), n);
  const middle = ma(20);
  const deviation = middle.value === null ? null : Math.sqrt(mean(closes.slice(-20).map(x => (x - middle.value!) ** 2)));
  let gain = 0, loss = 0;
  if (closes.length >= 15) {
    for (let i = 1; i <= 14; i++) { const d = closes[i]! - closes[i - 1]!; gain += Math.max(d, 0); loss += Math.max(-d, 0); }
    gain /= 14; loss /= 14;
    for (let i = 15; i < closes.length; i++) { const d = closes[i]! - closes[i - 1]!; gain = (gain * 13 + Math.max(d, 0)) / 14; loss = (loss * 13 + Math.max(-d, 0)) / 14; }
  }
  const rsi = closes.length < 15 ? null : loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  const ema = (values: number[], period: number): number[] => {
    if (values.length < period) return [];
    let current = mean(values.slice(0, period)); const out = [current];
    for (const v of values.slice(period)) { current += (v - current) * 2 / (period + 1); out.push(current); }
    return out;
  };
  const fast = ema(closes, 12), slow = ema(closes, 26);
  const macds = slow.map((v, i) => fast[i + 14]! - v);
  const signals = ema(macds, 9);
  const macd = macds.at(-1) ?? null, signal = signals.at(-1) ?? null;
  const weekly: StockBar[] = [];
  for (const b of bars) {
    const date = new Date(`${b.date}T00:00:00Z`); date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const monday = date.toISOString().slice(0, 10), previous = weekly.at(-1);
    if (previous?.date === monday) { previous.high = Math.max(previous.high, b.high); previous.low = Math.min(previous.low, b.low); previous.close = b.close; previous.volume += b.volume; }
    else weekly.push({ ...b, date: monday });
  }
  return { ok: true as const, view: VIEW_CONTRACT, kind: 'stock' as const, indicators: {
    ma20: middle, ma60: ma(60), ma120: ma(120),
    bb: { middle, upper: stockValue(deviation === null ? null : middle.value! + 2 * deviation, 20), lower: stockValue(deviation === null ? null : middle.value! - 2 * deviation, 20) },
    rsi14: stockValue(rsi, 15), macd: { line: stockValue(macd, 26), signal: stockValue(signal, 34), histogram: stockValue(signal === null || macd === null ? null : macd - signal, 34) },
  }, weekly };
}

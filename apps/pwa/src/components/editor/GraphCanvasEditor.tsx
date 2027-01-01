'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import {
  Background, Controls, Handle, MiniMap, Position, ReactFlow,
  type Connection, type Edge, type Node, type NodeChange, type NodeProps, type NodeTypes, type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import '@/components/workflows/node-status.css';
import '@/lib/graph-wiring.css';
import type { GraphKindEntry, GraphWizardSteps, NexusClient } from '@/nexus/client';
import type { NodeRunStatus } from '@/components/workflows/run-status-helpers';
import { nodeStatusClass } from '@/components/workflows/node-status-class';
import {
  CANVAS_NODE_SIZE, OUTCOME_SUGGESTIONS, addNode, addDesignGenNode, designGenCard, addVideoGenNode, videoGenCard, alignNodes, autoLayoutToFit, canvasOutcomeLabel, canvasUnitNames, canvasUnitOf, collapseCanvasUnits, projectCanvasGroups, connect, defaultOutcome, duplicateNode, emptyGraph, failTarget, fromYaml, layoutToYaml, mapServerIssues, moveNode, nudgeNodes, removeEdge, removeNode, searchNodes, setEntry, setFailTarget,
  setCanvasNodeBodyBrain, setGraphId, setTerminal, terminalNodes, toYaml, updateEdge, updateNode, validateGraph, canvasOperationsSummary,
  type AlignMode, type CanvasFlow, type CanvasGraph, type CanvasIssue,
} from './graph-canvas-model';
import { showMiniMap } from '@/components/workflows/WorkflowGraph';
import { useKeyboardShortcuts, type ShortcutBinding } from '@/components/workflows/useKeyboardShortcuts';
import { saveCanvasGraph } from './graph-canvas-save';
import { useIsDesktopApp } from '@/components/chat/use-stage-link';
import { weaveFileRequest } from './weave-file';
import { addScreenActionNode, screenActionCard } from './weave-play-model';
import { NodeBodyBrainFold, type NodeBodyBrainContext } from '@/components/workflows/NodeBodyBrainFold';
import { useWords } from '@/lib/screen-words';
import { nodeKindName } from './node-kind-words';
import { hoverFocus, mergeParallelEdges, routeEdges, WIRING_STYLE, wiringEdgeStyle } from '@/lib/graph-edge-route';
import { TIDY_EDGE_TYPES, type TidyEdgeData } from '@/components/workflows/TidyEdge';
import { aggregateGroupState, groupBoxes, groupNames, groupOf, isGroupNodeId, GROUP_NODE_PREFIX, type GroupState } from './graph-groups';
import { GROUP_BOX_NODE_TYPES, type GroupBoxData } from './GraphGroupBox';

/** What a toolbar extension (e.g. CGE-RUN's «실행») reads from the canvas. */
export interface GraphCanvasContext {
  graphId: string;
  yaml: string;
  /** Local check passed and, when a server check ran on this exact YAML, it passed too. */
  valid: boolean;
  /** The current YAML is what was last saved under `graphId`. */
  saved: boolean;
  graph: CanvasGraph;
  /** The canvas shows a film from a file of this computer. */
  film?: boolean;
  selectedNodeIds?: readonly string[];
  registerChaosDrop?: (handler: (node: string, monkey: string) => void) => () => void;
  steps?: GraphWizardSteps;
}

export const CHAOS_CARD_MIME = 'application/x-elanous-chaos-card';
const KIND_MIME = 'application/x-elanous-graph-kind';
const VIDEO_MIME = 'application/x-elanous-video-generation';
const DESIGN_MIME = 'application/x-elanous-design-generation';
const KIND_COLORS: Record<string, string> = {
  agent: '#3b82f6', gate: '#f59e0b', git: '#10b981', judge: '#a855f7',
  observe: '#06b6d4', hitl: '#f43f5e', subgraph: '#8b5cf6',
};

interface CanvasNodeData extends Record<string, unknown> {
  id: string;
  kind: string;
  recipe: string;
  entry: boolean;
  terminal: boolean;
  issueCount: number;
  flow: CanvasFlow;
  /** CGE-RUN — the node's state in the current demo run (absent when nothing ran). */
  runStatus?: NodeRunStatus;
  /** GRAPH-WIZARD v2 — Korean display name; the id stays underneath. */
  label?: string;
  /** CGE-UNITS — on a folded unit node (`group:<name>`): the card is that unit's headline (▣ 이름 · 눌러서 펼치기). */
  unit?: { name: string; state: GroupState };
  openUnit?: (name: string) => void;
  onSelect?: (id: string, multi: boolean) => void;
  onChaosDrop?: (node: string, monkey: string) => void;
}

/** Run state stays on the card as colour AND a word: the shared CSS only flashes «done» once, so without this a finished
 *  run left the canvas looking untouched (live check 10-07 22:3x). */
export const RUN_STATUS_LOOK: Record<NodeRunStatus, { word: string; ring: string; chip: string }> = {
  running: { word: '● 도는 중', ring: '#3b82f6', chip: 'bg-blue-500/15 text-blue-400' },
  done: { word: '✓ 끝', ring: '#10b981', chip: 'bg-emerald-500/15 text-emerald-400' },
  failed: { word: '✗ 실패', ring: '#ef4444', chip: 'bg-red-500/15 text-red-400' },
  skipped: { word: '– 건너뜀', ring: '#6b7280', chip: 'bg-muted text-muted-foreground' },
  blocked: { word: '⛔ blocked', ring: '#f97316', chip: 'bg-orange-500/15 text-orange-400' },
  awaiting_approval: { word: '⏸ 승인 대기', ring: '#f59e0b', chip: 'bg-amber-500/15 text-amber-400' },
};

/** CGE-UNITS — a folded unit card carries the unit's aggregated state; the tint follows GraphGroupBox's border. */
const UNIT_STATE_LOOK: Record<GroupState, { word: string; tint: string }> = {
  pending: { word: '대기', tint: 'var(--border, #94a3b8)' },
  running: { word: '도는 중', tint: '#f59e0b' },
  passed: { word: '통과', tint: 'var(--chart-2, #16a34a)' },
  failed: { word: '실패', tint: 'var(--destructive, #ef4444)' },
};
/** CGE-RUN node status → the unit state graph-groups aggregates over (a member with no run counts as 대기). */
const NODE_STATUS_TO_UNIT: Record<NodeRunStatus, GroupState> = {
  running: 'running', done: 'passed', blocked: 'failed', failed: 'failed', skipped: 'pending', awaiting_approval: 'running',
};

export function CanvasNodeCard({ data, selected }: NodeProps) {
  const node = data as CanvasNodeData;
  const t = useWords();
  const vertical = node.flow === 'vertical';
  const run = node.runStatus ? RUN_STATUS_LOOK[node.runStatus] : undefined;
  const unit = node.unit ? UNIT_STATE_LOOK[node.unit.state] : undefined;
  const interactive = Boolean(node.unit || node.onSelect);
  return (
    <div data-testid={`canvas-node-${node.id}`} data-run-status={node.runStatus}
      onDragOver={(event) => { if (node.onChaosDrop && Array.from(event.dataTransfer.types).includes(CHAOS_CARD_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } }}
      onDrop={(event) => { const monkey = event.dataTransfer.getData(CHAOS_CARD_MIME); if (node.onChaosDrop && monkey) { event.preventDefault(); event.stopPropagation(); node.onChaosDrop(node.id, monkey); } }}
      role={interactive ? 'button' : undefined} tabIndex={interactive ? 0 : undefined}
      aria-label={node.unit ? `묶음 ${node.unit.name}` : node.onSelect ? `${node.label ?? node.id} (${nodeKindName(node.kind, t)})` : undefined}
      aria-pressed={!node.unit && node.onSelect ? selected : undefined}
      onClick={(event) => { if (node.unit) { event.stopPropagation(); node.openUnit?.(node.unit.name); } }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (node.unit) {
          event.preventDefault();
          node.openUnit?.(node.unit.name);
        } else if (node.onSelect) {
          event.preventDefault();
          node.onSelect(node.id, event.shiftKey || event.metaKey || event.ctrlKey);
        }
      }}
      className={`rounded-lg border bg-background px-3 py-2 shadow-sm ${node.issueCount ? 'border-red-500' : selected ? 'border-primary' : 'border-border'} ${node.unit ? 'cursor-pointer nodrag nopan' : ''}`}
      style={{ width: CANVAS_NODE_SIZE.width, minHeight: CANVAS_NODE_SIZE.height, borderLeft: `4px solid ${unit ? unit.tint : KIND_COLORS[node.kind] ?? '#64748b'}`, ...(run ? { boxShadow: `0 0 0 2px ${run.ring}` } : {}) }}>
      <Handle id="in" type="target" position={vertical ? Position.Top : Position.Left} className="!h-3 !w-3" />
      {/* Back edges are routed below the row by graph-edge-route (GRAPH-EDGE-TIDY) — every edge still leaves «out» and enters «in». */}
      <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <span title={node.kind}>{node.unit ? '묶음 · 눌러서 펼치기' : nodeKindName(node.kind, t)}</span>
        {node.entry && <span className="rounded bg-emerald-500/15 px-1 text-emerald-500">시작</span>}
        {node.terminal && <span className="rounded bg-sky-500/15 px-1 text-sky-500">끝</span>}
        {node.issueCount > 0 && <span className="rounded bg-red-500/15 px-1 text-red-500">오류 {node.issueCount}</span>}
        {unit && <span className="rounded px-1 font-semibold" style={{ color: unit.tint }}>{unit.word}</span>}
        {run && <span className={`rounded px-1 font-semibold ${run.chip}`}>{run.word}</span>}
      </div>
      {node.unit
        ? <>
          {node.kind === 'subgraph' && isGroupNodeId(node.id) && <span className="text-[11px] text-violet-400">묶음 · 눌러서 안쪽 그래프 열기</span>}
          <div className="max-w-[150px] truncate text-sm font-semibold text-foreground" title={node.unit.name}>▣ {node.unit.name}</div>
        </>
        : node.label ? <>
          <div className="max-w-[150px] truncate text-sm font-semibold text-foreground" title={node.label}>{node.label}</div>
          <div className="font-mono text-[11px] text-muted-foreground">{node.id}</div>
        </> : <div className="font-mono text-sm font-semibold text-foreground">{node.id}</div>}
      <div className="max-w-[150px] truncate text-[11px] text-muted-foreground" title={node.recipe}>{node.recipe === 'none' ? '' : node.recipe}</div>
      <Handle id="out" type="source" position={vertical ? Position.Bottom : Position.Right} className="!h-3 !w-3" />
    </div>
  );
}

// CGE-UNITS — group boxes use the shared live-run GraphGroupBox component.
const NODE_TYPES: NodeTypes = { canvas: CanvasNodeCard, ...GROUP_BOX_NODE_TYPES };
/** Smallest zoom a fit may pick: 14px card ids and 12px edge labels stay ≥ ~11px on screen. */
const FIT_MIN_ZOOM = 0.85;
/** GRAPH-WIZARD — while the «말로 만들기» chat drives the canvas, a turn may fit the whole graph down to this zoom
 *  (a 9–12 node draft must be seen at once); hand editing keeps FIT_MIN_ZOOM. */
const WIZARD_FIT_MIN_ZOOM = 0.6;
/** Zoom/fit buttons follow the theme (the library default is a white panel, unreadable on the dark canvas). */
const CANVAS_CONTROL_TOKENS = {
  '--xy-controls-button-background-color': 'var(--card)',
  '--xy-controls-button-background-color-hover': 'var(--muted)',
  '--xy-controls-button-color': 'var(--foreground)',
  '--xy-controls-button-color-hover': 'var(--foreground)',
  '--xy-controls-button-border-color': 'var(--border)',
  '--xy-controls-box-shadow': '0 0 0 1px var(--border)',
} as CSSProperties;

/** How long the pointer must rest on a card before it counts as pointed at — a pass-over on the way to the chat takes less. */
const POINT_REST_MS = 400; // 출처: 내부 문서 `WORKFLOW-CANVAS` §7c — 지나가는 포인터는 고른 것이 아니다
type Selection = { type: 'node'; id: string } | { type: 'edge'; index: number } | null;
/** Result of the explicit «검증» (or of a save) for one exact YAML text. */
type Check = { yaml: string; issues: CanvasIssue[]; server: boolean; from?: 'save' } | null;

export function GraphCanvasEditor({
  palette,
  knownKinds,
  client,
  initialGraph,
  initialSaved,
  nodeStatus,
  onFailedNodeClick,
  renderActions,
  onChange,
  onSaved,
  replace,
  highlight,
  wizardMode = false,
  nodeLabels,
  wizardSteps,
  installedPacks,
  onKnowledgePackChange,
  bodyBrain, openFilm,
}: {
  palette: GraphKindEntry[];
  /** Every kind the daemon knows (no audience filter · WEAVE-PALETTE-NO-HQ-KITS-1213) — validation and the node panel's
   *  lookup use it so a saved graph's hq kit stays valid · absent = the palette. */
  knownKinds?: GraphKindEntry[];
  client: NexusClient | null;
  initialGraph?: CanvasGraph;
  /** True when `initialGraph` is already stored as «mine» (save then updates instead of creating). */
  initialSaved?: boolean;
  /** Per-node run progress (CGE-RUN) — painted with the shared node-status classes. */
  nodeStatus?: Record<string, NodeRunStatus>;
  onFailedNodeClick?: (id: string) => void;
  renderActions?: (context: GraphCanvasContext) => ReactNode;
  onChange?: (context: GraphCanvasContext) => void;
  /** Called after a successful create/update so lists elsewhere can refresh. */
  onSaved?: (graphId: string) => void;
  /** GRAPH-WIZARD — a graph pushed from outside (a chat turn or its undo). Applied once per `rev`;
   *  the save target («저장됨» vs new) stays as it was so a wizard edit of a saved graph updates it. */
  replace?: { rev: number; graph: CanvasGraph; autoLayout?: boolean };
  /** Node ids and edge keys (`from->to:outcome`) to flash briefly as «just added». */
  highlight?: { nodes: string[]; edges: string[] };
  /** GRAPH-WIZARD — the chat is driving: the palette becomes a strip, the properties panel opens only for a
   *  selected node/edge, and turns fit down to WIZARD_FIT_MIN_ZOOM — all so the canvas gets the width. */
  wizardMode?: boolean;
  /** GRAPH-WIZARD v2 — Korean node names by id (cards show the name, the id small underneath). */
  nodeLabels?: Record<string, string>;
  /** GRAPH-WIZARD-SAVE-RECIPES — the wizard's steps, sent with «저장» (the server keeps them for «실행»). */
  wizardSteps?: GraphWizardSteps;
  installedPacks?: Array<{ id: string; title: string }>;
  onKnowledgePackChange?: (packId: string) => void;
  /** CANVAS-NODE-BODY-BRAIN — inheritance sources ⊕ choices for the node panel's «몸·두뇌» fold. */
  bodyBrain?: NodeBodyBrainContext;
  /** Begin with the film the film window sent here. */
  openFilm?: boolean;
}) {
  const t = useWords();
  const desktop = useIsDesktopApp();
  const [file, setFile] = useState<{ name: string; text: string; film?: boolean } | null>(null);
  const [graph, setGraph] = useState<CanvasGraph>(() => initialGraph ?? emptyGraph(''));
  const [packOverrides, setPackOverrides] = useState<Record<string, string>>({});
  const [savedSteps, setSavedSteps] = useState<string | null>(() => initialSaved ? JSON.stringify(wizardSteps ?? {}) : null);
  const [loadedSteps, setLoadedSteps] = useState<GraphWizardSteps | undefined>(undefined);
  const effectiveSteps = (wizardSteps ?? loadedSteps) && Object.fromEntries(Object.entries(wizardSteps ?? loadedSteps ?? {}).map(([id, step]) =>
    [id, packOverrides[id] !== undefined && step.step === 'knowledge-rag' ? { ...step, arg: packOverrides[id] } : step]));
  const [selection, setSelection] = useState<Selection>(null);
  const [scopeNodes, setScopeNodes] = useState<readonly string[]>([]);
  const [canvasUndo, setCanvasUndo] = useState<{ graph: CanvasGraph; selected: readonly string[] } | null>(null);
  const draggingSelection = useRef(false);
  const unitNameRef = useRef<HTMLInputElement | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  /** The card the pointer last rested on. It stays the target while the pointer travels to the chat box; a click on a
   *  card is stronger, and an empty-canvas click or a new graph lets go of it. Passing over or dragging does not count. */
  const [pointed, setPointed] = useState<string | null>(null);
  const restedSince = useRef<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>(null);
  const [busy, setBusy] = useState<'validate' | 'save' | 'load' | null>(null);
  /** What the server holds for this editor session — decides create (POST) vs update (PUT). */
  const [saved, setSaved] = useState<{ id: string; yaml: string; version?: number; layout?: string } | null>(
    () => (initialSaved && initialGraph ? { id: initialGraph.graphId, yaml: toYaml(initialGraph) } : null));
  const [notice, setNotice] = useState<string | null>(null);
  const [graphs, setGraphs] = useState<Array<{ id: string; source: string }>>([]);
  const [linkTarget, setLinkTarget] = useState('');
  const [linkOutcome, setLinkOutcome] = useState<string | null>(null);
  const flowRef = useRef<ReactFlowInstance | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  // Phone-width canvas lays the graph top to bottom; the measured width decides, not the device.
  const [flow, setFlow] = useState<CanvasFlow>('horizontal');
  // GRAPH-EDGE-TIDY — the canvas never shrinks text below FIT_MIN_ZOOM; a long chain wraps onto the next line to fit
  // the measured width at that zoom (phone width: one top-to-bottom column that scrolls).
  const [lineLength, setLineLength] = useState<number | undefined>(undefined);
  const minZoomRef = useRef(FIT_MIN_ZOOM);
  minZoomRef.current = wizardMode ? WIZARD_FIT_MIN_ZOOM : FIT_MIN_ZOOM;
  useEffect(() => {
    const element = canvasRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 1000;
      setFlow(width < 640 ? 'vertical' : 'horizontal');
      // Bucketed so a few pixels of resize do not re-run the layout.
      setLineLength(width < 640 ? undefined : Math.floor(width / minZoomRef.current / 100) * 100);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Until someone drags a card, the layout follows the flow direction and the line length.
  const userMoved = useRef(false);
  const layoutRef = useRef({ flow, lineLength });
  layoutRef.current = { flow, lineLength };
  const relayout = useCallback((next: CanvasGraph) =>
    userMoved.current || next.nodes.length < 2 ? next : autoLayoutToFit(next, layoutRef.current.flow, layoutRef.current.lineLength), []);
  /** Fit, but never below FIT_MIN_ZOOM — when the graph is larger than that, show it from its start and let the
   *  person pan/scroll instead of shrinking the text. */
  const fitCanvas = useCallback((duration = 0) => {
    // After the relayout has rendered (a frame is not always enough for the store to take the new positions).
    setTimeout(() => {
      const instance = flowRef.current;
      const element = canvasRef.current;
      if (!instance) return;
      void Promise.resolve(instance.fitView({ padding: 0.12, maxZoom: 1.1, minZoom: minZoomRef.current, ...(duration ? { duration } : {}) })).then(() => {
        const nodes = instance.getNodes();
        if (!element || nodes.length === 0) return;
        const bounds = instance.getNodesBounds(nodes);
        const { zoom, x, y } = instance.getViewport();
        const box = element.getBoundingClientRect();
        const pad = 24;
        const overX = bounds.width * zoom + 2 * pad > box.width;
        const overY = bounds.height * zoom + 2 * pad > box.height;
        if (overX || overY) {
          void instance.setViewport({ zoom, x: overX ? pad - bounds.x * zoom : x, y: overY ? pad - bounds.y * zoom : y });
        }
      });
    }, 80);
  }, []);
  const laidOutFor = useRef<string>(`horizontal:undefined`);
  useEffect(() => {
    const key = `${flow}:${lineLength}`;
    if (key === laidOutFor.current || userMoved.current) return;
    laidOutFor.current = key;
    setGraph((current) => relayout(current));
    fitCanvas();
  }, [flow, lineLength, relayout, fitCanvas]);
  /** Measured card sizes (React Flow `dimensions` changes) — routing uses them, the fixed card size until measured. */
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({});

  // CGE-UNITS — 유닛 두 보기를 라이브 런 페이지와 같은 graph-groups 부품으로 배선한다: 접은 보기(묶음마다 노드 하나 ·
  // 눌러서 안쪽 그래프 열기 · 부모›유닛 빵부스러기)와 통합 보기(모든 묶음을 한 그래프에 펼쳐 이름 붙은 그룹 상자).
  const [collapsedUnits, setCollapsedUnits] = useState<ReadonlySet<string>>(() => new Set());
  const [enteredUnit, setEnteredUnit] = useState<string | null>(null);
  // Per-box navigation focuses that unit; global folding keeps other folded units visible.
  const [focusOnlyUnit, setFocusOnlyUnit] = useState(false);
  const units = useMemo(() => canvasUnitNames(graph), [graph]);
  const unitOf = useMemo(() => canvasUnitOf(graph), [graph]);
  const unitMembers = useMemo(() => {
    const byUnit = new Map<string, string[]>();
    for (const node of graph.nodes) {
      const unit = unitOf.get(node.id);
      if (unit) byUnit.set(unit, [...(byUnit.get(unit) ?? []), node.id]);
    }
    return byUnit;
  }, [graph, unitOf]);
  // A loaded graph may not carry the units the view had folded — keep only names this graph still has.
  useEffect(() => {
    setCollapsedUnits((current) => {
      const next = new Set([...current].filter((unit) => units.includes(unit)));
      return next.size === current.size ? current : next;
    });
  }, [units]);
  /** 한 묶음이라도 접혀 있으면 캔버스는 보기(읽기 전용) — 편집은 통합 보기에서 한다. */
  const navigation = (collapsedUnits.size > 0 || enteredUnit !== null) && units.length > 0;
  const viewGraph = useMemo(() => enteredUnit !== null && focusOnlyUnit
    ? projectCanvasGroups(graph, collapsedUnits, enteredUnit)
    : navigation ? autoLayoutToFit(collapseCanvasUnits(graph, enteredUnit !== null
      ? new Set([...collapsedUnits].filter((unit) => unit !== enteredUnit)) : collapsedUnits), flow, lineLength)
    : graph,
    [graph, collapsedUnits, enteredUnit, focusOnlyUnit, navigation, flow, lineLength]);
  /** 상자 머리 «접기» — 그 묶음만 접는다(보고 있던 유닛이면 빵부스러기도 지운다). */
  const foldUnit = useCallback((unit: string) => {
    setCollapsedUnits((current) => new Set([...current, unit]));
    setEnteredUnit((current) => (current === unit ? null : current));
    setFocusOnlyUnit(true);
  }, []);
  /** 접힌 묶음 노드를 누르면 그 묶음의 안쪽 그래프가 열리고 빵부스러기가 부모›유닛 을 가리킨다. */
  const openUnit = useCallback((unit: string) => {
    setEnteredUnit(unit);
    // Wait for ReactFlow to commit the expanded box before fitting that box alone.
    setTimeout(() => {
      const instance = flowRef.current;
      const target = instance?.getNodes().find((entry) => entry.type === 'groupBox' && (entry.data as GroupBoxData | undefined)?.group === unit);
      if (instance && target) void instance.fitView({ nodes: [{ id: target.id }], duration: 600, maxZoom: 1.4, padding: 0.2 });
    }, 80);
  }, []);
  /** 전역 토글 — 접은 보기(전부 접힘) ↔ 통합 보기(전부 펼침). */
  const toggleUnitView = useCallback(() => {
    setCollapsedUnits((current) => (current.size === units.length ? new Set() : new Set(units)));
    setEnteredUnit(null);
    setFocusOnlyUnit(false);
  }, [units]);
  const unitState = useCallback((members: readonly string[]): GroupState =>
    aggregateGroupState(members.map((id) => {
      const status = nodeStatus?.[id];
      return status !== undefined ? NODE_STATUS_TO_UNIT[status] : 'pending';
    })), [nodeStatus]);
  // Opening a unit fits its own box below; a whole-canvas fit here would override that target.
  useEffect(() => { if (enteredUnit === null) fitCanvas(300); }, [collapsedUnits, enteredUnit, fitCanvas]);

  const appliedRev = useRef<number | null>(null);
  useEffect(() => {
    if (!replace || appliedRev.current === replace.rev) return;
    appliedRev.current = replace.rev;
    setGraph(relayout(replace.graph));
    setPackOverrides({});
    setLoadedSteps(undefined);
    setSelection(null);
    setPointed(null);
    setCanvasUndo(null);
    setCheck(null);
    setEditError(null);
    // On a phone the canvas sits in a scrolled column under the toolbar — bring it into view so the change is seen.
    if (flow === 'vertical') canvasRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    fitCanvas(300);
  }, [replace]);
  const newNodes = useMemo(() => new Set(highlight?.nodes ?? []), [highlight]);
  const newEdges = useMemo(() => new Set(highlight?.edges ?? []), [highlight]);

  const known = knownKinds ?? palette;
  const kinds = useMemo(() => known.map((entry) => entry.kind), [known]);
  const yaml = useMemo(() => toYaml(graph), [graph]);
  const operations = useMemo(() => canvasOperationsSummary(graph), [graph]);
  // CANVAS-LAYOUT-FILE — coordinates persist as `<id>.layout.yaml` once they are someone's (a drag or a loaded sidecar);
  // until then the canvas auto-places and nothing is stored.
  const layoutYaml = useMemo(() => { try { return layoutToYaml(graph); } catch { return undefined; } }, [graph]);
  const positioned = userMoved.current || Boolean(graph.layout);
  const local = useMemo(() => validateGraph(graph, file ? undefined : kinds), [graph, kinds, file]);
  const current = check?.yaml === yaml ? check : null;
  const serverIssues = current?.server ? current.issues : [];
  const issues = [...local.issues, ...serverIssues];
  const chaosDropRef = useRef<((node: string, monkey: string) => void) | null>(null);
  const registerChaosDrop = useCallback((handler: (node: string, monkey: string) => void) => {
    chaosDropRef.current = handler;
    return () => { if (chaosDropRef.current === handler) chaosDropRef.current = null; };
  }, []);
  const context: GraphCanvasContext = {
    registerChaosDrop,
    graphId: graph.graphId, yaml, graph, selectedNodeIds: (hovered && graph.nodes.some(node => node.id === hovered) ? [hovered] : scopeNodes.length || !pointed ? scopeNodes : [pointed]).filter(id => graph.nodes.some(node => node.id === id)),
    ...(effectiveSteps ? { steps: effectiveSteps } : {}),
    ...(file?.film ? { film: true } : {}),
    valid: local.ok && serverIssues.length === 0,
    saved: saved?.id === graph.graphId && saved.yaml === yaml && (!positioned || saved.layout === layoutYaml) &&
      (savedSteps === null || savedSteps === JSON.stringify(effectiveSteps ?? {})),
  };
  const contextRef = useRef(context);
  contextRef.current = context;
  // `graph` too: a drag changes positions but not the YAML, and the wizard needs to see the canvas as it stands.
  useUnsavedEdit(!context.saved && (graph.nodes.length > 0 || saved?.id === graph.graphId));
  useEffect(() => { onChange?.(contextRef.current); }, [onChange, graph, yaml, file?.film, context.valid, context.saved, scopeNodes, hovered, pointed, JSON.stringify(effectiveSteps)]);

  useEffect(() => {
    if (!client) return;
    let live = true;
    client.getRunGraphs().then((list) => { if (live) setGraphs(list.graphs); }).catch(() => { /* the load menu just stays empty */ });
    return () => { live = false; };
  }, [client, saved]);

  const edit = useCallback((change: (current: CanvasGraph) => CanvasGraph) => {
    // A folded canvas is a computed view. Keep every editor entry point from mutating its source graph.
    if (navigation) return;
    if (!draggingSelection.current) setCanvasUndo(null);
    setGraph((current) => {
      try {
        const next = change(current);
        // A v2 graph takes coordinate moves only (CANVAS-EDIT-DIFF owns v2 writes) — refuse the edit here, not in render.
        if (next.source?.v2) toYaml(next);
        setEditError(null);
        return next;
      } catch (error) {
        setEditError(error instanceof Error ? error.message : String(error));
        return current;
      }
    });
  }, [navigation]);

  function selectionAction(action: 'copy' | 'group' | 'delete') {
    if (navigation || !scopeNodes.length) return;
    const selected = new Set(scopeNodes);
    let next: CanvasGraph;
    let nextSelection: readonly string[] = scopeNodes;
    if (action === 'delete') {
      if (graph.opaqueEdges?.length) {
        setEditError(t('Cannot delete nodes while the graph has unsupported edges.'));
        return;
      }
      next = scopeNodes.reduce((current, id) => removeNode(current, id), graph);
      if (next.layout?.groups) next = { ...next, layout: { ...next.layout, groups: next.layout.groups.map(group => ({ ...group, nodes: group.nodes.filter(id => !selected.has(id)) })).filter(group => group.nodes.length > 0) } };
      nextSelection = [];
    } else if (action === 'group') {
      const name = unitNameRef.current?.value.trim() ?? '';
      if (!name) { setEditError(t('Enter a unit name.')); return; }
      if (canvasUnitNames(graph).includes(name)) { setEditError(t('That unit name already exists.')); return; }
      next = { ...graph, nodes: graph.nodes.map(node => selected.has(node.id) ? { ...node, extra: { ...node.extra, group: name } } : node) };
    } else {
      const used = new Set(graph.nodes.map(node => node.id));
      const ids = new Map<string, string>();
      if (graph.opaqueEdges?.some(edge => typeof edge.value.from === 'string' && selected.has(edge.value.from))) {
        setEditError(t('Cannot copy selected nodes with unsupported edges.'));
        return;
      }
      const copies = graph.nodes.filter(node => selected.has(node.id)).map(node => {
        let id = `${node.id}-copy`;
        for (let n = 2; used.has(id); n++) id = `${node.id}-copy-${n}`;
        used.add(id);
        ids.set(node.id, id);
        return { ...node, id, x: node.x + 40, y: node.y + 40 };
      });
      next = { ...graph, nodes: [...graph.nodes, ...copies], edges: [...graph.edges, ...graph.edges.flatMap(edge => {
        const from = ids.get(edge.from), to = ids.get(edge.to);
        if (!from || !to) return [];
        const { sourceMapIndex: _sourceMapIndex, ...copy } = edge;
        return [{ ...copy, from, to }];
      })] };
      nextSelection = copies.map(node => node.id);
    }
    try {
      if (next.source?.v2) toYaml(next);
      setCanvasUndo({ graph, selected: scopeNodes });
      setGraph(next);
      setScopeNodes(nextSelection);
      setSelection(null);
      setEditError(null);
      userMoved.current = true;
    } catch (error) { setEditError(error instanceof Error ? error.message : String(error)); }
  }

  function undoCanvasAction() {
    if (navigation || !canvasUndo) return;
    setGraph(canvasUndo.graph);
    setScopeNodes(canvasUndo.selected);
    setSelection(null);
    setCanvasUndo(null);
    setEditError(null);
  }

  const fitSoon = useCallback(() => fitCanvas(200), [fitCanvas]);

  const selectNode = useCallback((id: string, multi = false) => {
    if (navigation) return;
    setSelection({ type: 'node', id });
    setScopeNodes((previous) => multi ? (previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]) : [id]);
  }, [navigation]);

  // RTCU-WEAVE-PLAY-NODE — «화면 행동» = the existing capability kind requiring computer-use.run@1 (no new kind).
  const screenCard = screenActionCard(palette);
  function addScreenAction() {
    if (navigation || !screenCard) return;
    let added: string | null = null;
    edit((current) => {
      const result = addScreenActionNode(current, screenCard, { flow });
      added = result.id;
      return result.graph;
    });
    if (added) selectNode(added);
    fitSoon();
  }

  const designCard = designGenCard();
  function addDesign(at?: { x: number; y: number }) {
    if (navigation) return;
    let added: string | null = null;
    edit((current) => {
      const result = addDesignGenNode(current, { flow, ...at });
      added = result.id;
      return result.graph;
    });
    if (added) selectNode(added);
    if (!at) fitSoon();
  }

  const videoCard = videoGenCard();
  function addVideo(at?: { x: number; y: number }) {
    if (navigation) return;
    let added: string | null = null;
    edit(current => { const result = addVideoGenNode(current, { flow, ...at }); added = result.id; return result.graph; });
    if (added) selectNode(added);
    if (!at) fitSoon();
  }

  function addKind(kind: string, at?: { x: number; y: number }) {
    if (navigation) return;
    let added: string | null = null;
    edit((current) => {
      const result = addNode(current, { kind, flow, ...(at ?? {}) });
      added = result.id;
      return result.graph;
    });
    if (added) selectNode(added);
    if (!at) fitSoon();
  }

  // WEAVE-EDITOR-COMFORT — search, align, minimap, and keyboard shortcuts for large weaves.
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);
  const [minimapHidden, setMinimapHidden] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const searchMatches = useMemo(() => searchNodes(viewGraph, searchQuery, nodeLabels), [viewGraph, searchQuery, nodeLabels]);
  const searchActive = searchQuery.trim().length > 0;
  const searchMatchSet = useMemo(() => new Set(searchMatches.map((node) => node.id)), [searchMatches]);
  const minimapEligible = showMiniMap(viewGraph.nodes.length);
  const minimapVisible = minimapEligible && !minimapHidden;

  const focusNodeOnCanvas = useCallback((nodeId: string) => {
    if (!navigation) {
      setSelection({ type: 'node', id: nodeId });
      setScopeNodes([nodeId]);
    }
    const instance = flowRef.current;
    if (instance) void instance.fitView({ nodes: [{ id: nodeId }], duration: 250, maxZoom: 1.2, padding: 0.25 });
  }, [navigation]);

  const updateSearchQuery = useCallback((nextQuery: string) => {
    setSearchQuery(nextQuery);
    setSearchIndex(0);
    const matches = searchNodes(viewGraph, nextQuery, nodeLabels);
    if (matches.length > 0) focusNodeOnCanvas(matches[0]!.id);
  }, [viewGraph, nodeLabels, focusNodeOnCanvas]);

  const stepSearch = useCallback((delta: number) => {
    if (searchMatches.length === 0) return;
    const nextIdx = (searchIndex + delta + searchMatches.length) % searchMatches.length;
    setSearchIndex(nextIdx);
    focusNodeOnCanvas(searchMatches[nextIdx]!.id);
  }, [searchMatches, searchIndex, focusNodeOnCanvas]);

  const selectedTargetIds = useMemo(() => {
    if (scopeNodes.length > 0) return scopeNodes.filter((id) => graph.nodes.some((node) => node.id === id));
    if (selection?.type === 'node' && graph.nodes.some((node) => node.id === selection.id)) return [selection.id];
    return [];
  }, [scopeNodes, selection, graph.nodes]);
  const canAlignSelected = !navigation && selectedTargetIds.length >= 2;

  const runAlign = useCallback((mode: AlignMode) => {
    if (navigation || selectedTargetIds.length < 2) return;
    userMoved.current = true;
    edit((current) => alignNodes(current, selectedTargetIds, mode));
  }, [navigation, selectedTargetIds, edit]);

  const runAutoAlign = useCallback(() => {
    if (navigation || graph.nodes.length < 2) return;
    userMoved.current = false;
    edit((current) => autoLayoutToFit(current, layoutRef.current.flow, layoutRef.current.lineLength));
    fitCanvas(200);
  }, [navigation, graph.nodes.length, edit, fitCanvas]);

  const moveBetweenSteps = useCallback((key: string) => {
    const currentId = selectedTargetIds[0];
    if (!currentId) return;
    const current = viewGraph.nodes.find((node) => node.id === currentId);
    if (!current) return;
    const direction = key === 'ArrowUp' ? { x: 0, y: -1 } : key === 'ArrowDown' ? { x: 0, y: 1 } : key === 'ArrowLeft' ? { x: -1, y: 0 } : { x: 1, y: 0 };
    const candidates = viewGraph.nodes.filter((node) => {
      if (node.id === current.id) return false;
      const dx = node.x - current.x;
      const dy = node.y - current.y;
      return dx * direction.x + dy * direction.y > 0;
    });
    const next = candidates.sort((a, b) => {
      const aDx = a.x - current.x, aDy = a.y - current.y;
      const bDx = b.x - current.x, bDy = b.y - current.y;
      const aForward = aDx * direction.x + aDy * direction.y;
      const bForward = bDx * direction.x + bDy * direction.y;
      const aCross = Math.abs(aDx * direction.y - aDy * direction.x);
      const bCross = Math.abs(bDx * direction.y - bDy * direction.x);
      return (aCross / aForward) - (bCross / bForward) || aForward - bForward;
    })[0];
    if (next) selectNode(next.id);
  }, [selectedTargetIds, viewGraph.nodes, selectNode]);

  const connectFromOutput = useCallback(() => {
    const source = selectedTargetIds[0];
    const target = source ? graph.nodes.find((node) => node.id !== source)?.id : undefined;
    if (!source || !target) return;
    edit((current) => connect(current, source, target, defaultOutcome(current, source)));
    setLinkTarget(target);
    setLinkOutcome(null);
  }, [selectedTargetIds, graph.nodes, edit]);

  const shortcuts: ShortcutBinding[] = useMemo(() => {
    const bindings: ShortcutBinding[] = [
      { key: 'f', metaOrCtrl: true, handler: () => searchRef.current?.focus() },
      { key: '/', handler: () => searchRef.current?.focus() },
      { key: 'Escape', preventDefault: false, handler: () => {
        if (searchQuery) setSearchQuery('');
        else { setSelection(null); setScopeNodes([]); setPointed(null); }
      } },
      { key: 'a', metaOrCtrl: true, handler: () => setScopeNodes(viewGraph.nodes.map((node) => node.id)) },
      { key: '0', metaOrCtrl: true, handler: () => fitCanvas(200) },
      { key: '0', handler: () => fitCanvas(200) },
    ];
    if (!navigation) {
      const removeSelected = () => {
        if (selectedTargetIds.length > 0) {
          const targets = new Set(selectedTargetIds);
          edit((current) => {
            let next = current;
            for (const id of targets) next = removeNode(next, id);
            return next;
          });
          setSelection(null);
          setScopeNodes([]);
          setPointed(null);
          return;
        }
        if (selection?.type === 'edge') {
          const edgeIndex = selection.index;
          edit((current) => removeEdge(current, edgeIndex));
          setSelection(null);
        }
      };
      bindings.push(
        { key: 'Delete', handler: removeSelected },
        { key: 'Backspace', handler: removeSelected },
        { key: 'd', metaOrCtrl: true, handler: () => {
          const target = selectedTargetIds[0];
          if (!target) return;
          let duplicated: string | null = null;
          edit((current) => {
            const result = duplicateNode(current, target, layoutRef.current.flow);
            duplicated = result.id;
            return result.graph;
          });
          if (duplicated) { setSelection({ type: 'node', id: duplicated }); setScopeNodes([duplicated]); }
        } },
        { key: 't', shift: true, alt: true, handler: () => runAutoAlign() },
        ...(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] as const).flatMap((key) => [
          { key, shift: false, handler: () => {
            if (selectedTargetIds.length > 1) {
              const delta = key === 'ArrowUp' ? [0, -20] : key === 'ArrowDown' ? [0, 20] : key === 'ArrowLeft' ? [-20, 0] : [20, 0];
              userMoved.current = true;
              edit((current) => nudgeNodes(current, selectedTargetIds, delta[0]!, delta[1]!));
            } else moveBetweenSteps(key);
          } },
          { key, shift: true, handler: () => {
            if (selectedTargetIds.length === 0) return;
            const delta = key === 'ArrowUp' ? [0, -40] : key === 'ArrowDown' ? [0, 40] : key === 'ArrowLeft' ? [-40, 0] : [40, 0];
            userMoved.current = true;
            edit((current) => nudgeNodes(current, selectedTargetIds, delta[0]!, delta[1]!));
          } },
        ]),
      );
    }
    return bindings;
  }, [navigation, searchQuery, viewGraph.nodes, selectedTargetIds, selection, edit, fitCanvas, runAutoAlign, moveBetweenSteps]);
  useKeyboardShortcuts(shortcuts);

  const nodeIssueCount = useMemo(() => {
    const counts = new Map<string, number>();
    for (const issue of issues) if (issue.nodeId) counts.set(issue.nodeId, (counts.get(issue.nodeId) ?? 0) + 1);
    return counts;
  }, [issues]);
  const ends = useMemo(() => new Set(terminalNodes(viewGraph)), [viewGraph]);
  // GRAPH-EDGE-TIDY — same-pair outcomes merge into one edge; forward edges curve, a forward edge that would cross a
  // card detours above the row, back edges arc below it in their own lane; label pills avoid cards and each other.
  const routed = useMemo(() => routeEdges(
    viewGraph.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y, ...(sizes[node.id] ?? CANVAS_NODE_SIZE) })),
    mergeParallelEdges(viewGraph.edges),
    { flow, rename: canvasOutcomeLabel },
  ), [viewGraph.nodes, viewGraph.edges, sizes, flow]);
  const focus = hoverFocus(viewGraph.nodes.some((node) => node.id === hovered) ? hovered : null, routed);
  const cards: Node[] = viewGraph.nodes.map((node) => ({
    id: node.id,
    type: 'canvas',
    position: { x: node.x, y: node.y },
    // Without its measured size React Flow hides a rebuilt card for a moment; the pointer then «leaves» it and pointing never sticks.
    ...(sizes[node.id] ? { measured: sizes[node.id] } : {}),
    selected: scopeNodes.length ? scopeNodes.includes(node.id) : pointed === node.id,
    draggable: graph.nodes.some((candidate) => candidate.id === node.id),
    zIndex: 1,
    className: [nodeStatus ? nodeStatusClass(nodeStatus[node.id]) : '', newNodes.has(node.id) ? 'graph-wizard-new' : ''].filter(Boolean).join(' ') || undefined,
    ...(focus && !focus.nodes.has(node.id) ? { style: { opacity: WIRING_STYLE.dimNode } } : (searchActive && searchMatches.length > 0 && !searchMatchSet.has(node.id)) ? { style: { opacity: WIRING_STYLE.dimNode } } : {}),
    data: { id: node.id, kind: node.kind, recipe: node.recipe,
      ...(!navigation && graph.nodes.some(candidate => candidate.id === node.id) ? { onSelect: selectNode, onChaosDrop: (id: string, monkey: string) => chaosDropRef.current?.(id, monkey) } : {}), ...((nodeLabels?.[node.id] || (node.extra?.requires === 'atelier.storyboard-shot@1' && typeof (node.extra.with as any)?.shot?.action === 'string' ? nodeLabels?.[node.id] || (node.extra!.with as any).shot.action : '')) ? { label: nodeLabels?.[node.id] || (node.extra!.with as any).shot.action } : {}), entry: viewGraph.entry === node.id, terminal: ends.has(node.id), issueCount: nodeIssueCount.get(node.id) ?? 0, flow,
      ...(isGroupNodeId(node.id) ? { unit: { name: node.id.slice(GROUP_NODE_PREFIX.length), state: unitState(unitMembers.get(node.id.slice(GROUP_NODE_PREFIX.length)) ?? []) }, openUnit } : {}),
      ...(nodeStatus?.[node.id] ? { runStatus: nodeStatus[node.id] } : {}) } satisfies CanvasNodeData,
  }));
  const flowEdges: Edge[] = routed.map((route) => {
    // GRAPH-WIZARD — edges the chat just added stay highlighted (thicker, wizard purple, animated).
    const fresh = route.indexes.some((index) => {
      const edge = viewGraph.edges[index];
      return edge !== undefined && newEdges.has(`${edge.from}->${edge.to}:${edge.outcome}`);
    });
    const wiring = wiringEdgeStyle(focus, route.id);
    return {
    id: route.id,
    source: route.from,
    target: route.to,
    sourceHandle: 'out',
    targetHandle: 'in',
    type: 'tidy',
    data: { route } satisfies TidyEdgeData,
    selected: selection?.type === 'edge' && route.indexes.some((index) => {
      const edge = viewGraph.edges[index];
      const original = graph.edges[selection.index];
      return !!(edge && original && edge.from === original.from && edge.to === original.to && edge.outcome === original.outcome);
    }),
    className: focus?.edges.has(route.id) ? 'wiring-edge-flow' : undefined,
    animated: wiring.animated || fresh || (nodeStatus?.[route.from] === 'done' && nodeStatus?.[route.to] === 'running'),
    ...(focus ? { style: wiring.style } : fresh ? { style: { stroke: '#a855f7', strokeWidth: 3 } } : {}),
    };
  });
  // CGE-UNITS: shared group-box projection; folded views are navigational and read-only.
  const boxes = useMemo(() => groupBoxes(
    viewGraph.nodes.map((node) => ({ id: node.id, position: { x: node.x, y: node.y }, ...(sizes[node.id] ?? CANVAS_NODE_SIZE) })),
    unitOf,
  ), [viewGraph, sizes, unitOf]);
  const boxNodes: Node[] = focusOnlyUnit && enteredUnit !== null ? [] : boxes.map((box) => ({
    id: box.id, type: 'groupBox', position: { x: box.x, y: box.y }, zIndex: 0,
    selectable: false, draggable: false, focusable: false,
    data: { group: box.group, state: unitState(box.members), memberCount: box.members.length, stepCount: box.members.length, width: box.width, height: box.height, onCollapse: foldUnit } satisfies GroupBoxData,
  }));
  const flowNodes: Node[] = [...boxNodes, ...cards];

  function onNodesChange(changes: NodeChange[]) {
    const selections = changes.filter((change) => change.type === 'select' && graph.nodes.some((node) => node.id === change.id));
    if (!navigation && selections.length) {
      setScopeNodes((current) => {
        const selected = new Set(current);
        for (const change of selections) {
          if (change.type === 'select') {
            if (change.selected) selected.add(change.id); else selected.delete(change.id);
          }
        }
        return graph.nodes.filter((node) => selected.has(node.id)).map((node) => node.id);
      });
      setSelection(null);
    }
    for (const change of changes) {
      if (change.type === 'dimensions' && change.dimensions) {
        const { id, dimensions } = change;
        setSizes((current) => current[id]?.width === dimensions.width && current[id]?.height === dimensions.height ? current : { ...current, [id]: dimensions });
      }
      if (change.type === 'position' && change.position && graph.nodes.some((node) => node.id === change.id)) {
        const { id, position } = change;
        if (change.dragging && !draggingSelection.current && !navigation) {
          draggingSelection.current = true;
          setCanvasUndo({ graph, selected: scopeNodes });
        }
        if (change.dragging) userMoved.current = true;
        // In a unit view the canvas shows a computed layout — the stored graph keeps its own positions.
        if (!navigation) edit((current) => moveNode(current, id, position.x, position.y));
      }
    }
  }

  /** «검증» — never saves. Local check first; when it passes, the server loader (`/v1/graphs/validate`) decides. */
  async function runCheck() {
    setNotice(null);
    const checking = yaml;
    if (!local.ok || !client) { setCheck({ yaml: checking, issues: local.issues, server: false }); return; }
    setBusy('validate');
    try {
      if (graph.source?.v2) {
        const response = await client.checkGraphV2(graph.graphId, { nextYaml: checking });
        setCheck({ yaml: checking, issues: response.issues.map(issue => ({ source: 'server', message: issue.message })), server: true });
      } else {
        const response = await client.validateGraph('harness', checking);
        setCheck({ yaml: checking, issues: response.ok && response.errors.length === 0 ? [] : mapServerIssues(checking, response), server: true });
      }
    } catch (error) {
      setCheck({ yaml: checking, issues: [{ source: 'server', message: `검증 요청 실패: ${error instanceof Error ? error.message : String(error)}` }], server: true });
    } finally {
      setBusy(null);
    }
  }

  async function openFile(action: 'open' | 'open-film' = 'open') {
    setBusy('load');
    setEditError(null);
    try {
      const selected = await weaveFileRequest({ action });
      if (!selected) return;
      if (typeof selected.text !== 'string' || !selected.name) throw Error('Could not open the weave file.');
      const { text, name, film } = selected;
      const next = fromYaml(text);
      await weaveFileRequest({ action: 'shown' });
      setFile({ name, text, ...(film ? { film } : {}) });
      setGraph(relayout(next));
      setSelection(null);
      setCheck(null);
      setSaved({ id: next.graphId, yaml: text });
      setSavedSteps(null);
      setLoadedSteps(undefined);
      setPackOverrides({});
      userMoved.current = false;
      setNotice(t('Opened {name}', { name }));
      fitSoon();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setEditError(t('Could not open the file: {reason}', { reason: t(error instanceof Error ? error.message : String(error)) }));
    } finally { setBusy(null); }
  }
  const filmAsked = useRef(false);
  useEffect(() => {
    if (!openFilm || !desktop || filmAsked.current) return;
    filmAsked.current = true;
    void openFile('open-film');
  }, [openFilm, desktop]);

  /** One press goes back to the film, with what was changed here. */
  async function backToFilm() {
    if (file && file.text !== yaml && !await save()) return;
    try {
      await weaveFileRequest({ action: 'film' });
      setSelection(null);
      setScopeNodes([]);
    } catch (error) { setEditError(t(error instanceof Error ? error.message : String(error))); }
  }

  /** true = the chosen file holds what the canvas shows. */
  async function save(): Promise<boolean> {
    if (file) {
      // The film window cannot read a film with an empty shot, so it is said here and the file stays as it was.
      const shots = file.film ? graph.nodes.filter(node => node.extra?.requires === 'atelier.storyboard-shot@1') : [];
      const empty = shots.findIndex(node => {
        const action = ((node.extra?.with as Record<string, unknown> | undefined)?.shot as Record<string, unknown> | undefined)?.action;
        return typeof action !== 'string' || !action.trim();
      });
      if (empty >= 0) {
        setSelection({ type: 'node', id: shots[empty]!.id });
        setEditError(t('Shot {n} does not say what happens. Write it, then save. The film has not been changed.', { n: String(empty + 1) }));
        return false;
      }
      setBusy('save');
      setEditError(null);
      try {
        await weaveFileRequest({ action: 'save', text: yaml });
        setFile({ ...file, text: yaml });
        setSaved({ id: graph.graphId, yaml });
        setNotice(t('Saved {name}', { name: file.name }));
        return true;
      } catch (error) { setEditError(t(error instanceof Error ? error.message : String(error))); }
      finally { setBusy(null); }
      return false;
    }
    if (!client || !local.ok) { void runCheck(); return false; }
    setBusy('save');
    setNotice(null);
    const savingYaml = yaml;
    const savingId = graph.graphId;
    const savingLayout = positioned ? layoutYaml : undefined;
    try {
      if (graph.source?.v2) {
        const applied = await client.applyGraphV2(savingId, { baseYaml: saved?.id === savingId ? saved.yaml : savingYaml, nextYaml: savingYaml });
        if (savingLayout) await client.putGraphV2Layout(savingId, savingLayout, applied.hash);
        setSaved({ id: savingId, yaml: savingYaml, ...(savingLayout !== undefined ? { layout: savingLayout } : {}) });
        setNotice(t('Saved {name}', { name: savingId }));
        onSaved?.(savingId);
        return false;
      }
      const result = await saveCanvasGraph(client, savingId, savingYaml, saved?.id === savingId ? 'update' : 'create', effectiveSteps, savingLayout);
      if (result.ok) {
        setSaved({ id: savingId, yaml: savingYaml, ...(result.version !== undefined ? { version: result.version } : {}), ...(savingLayout !== undefined ? { layout: savingLayout } : {}) });
        setSavedSteps(JSON.stringify(effectiveSteps ?? {}));
        setNotice(`«${savingId}» 를 ${result.created ? '새로 ' : ''}저장했습니다${result.version !== undefined ? ` (v${result.version})` : ''}`);
        onSaved?.(savingId);
      } else {
        setCheck({ yaml: savingYaml, issues: result.issues, server: true, from: 'save' });
      }
    } catch (error) {
      setCheck({ yaml: savingYaml, issues: [{ source: 'server', message: t('Save failed: {reason}', { reason: error instanceof Error ? error.message : String(error) }) }], server: true, from: 'save' });
    } finally {
      setBusy(null);
    }
    return false;
  }

  async function load(id: string) {
    if (!client || !id) return;
    setBusy('load');
    try {
      const loaded = await client.getRunGraphYaml(id);
      setFile(null);
      // A stored sidecar places the cards as they were left; without one the canvas auto-places.
      let next: CanvasGraph;
      try { next = fromYaml(loaded.yaml, loaded.layout); } catch { next = fromYaml(loaded.yaml); }
      userMoved.current = false;
      setGraph(next.layout ? next : relayout(next));
      setPackOverrides({});
      setLoadedSteps(loaded.steps);
      setSavedSteps(JSON.stringify(loaded.steps ?? {}));
      setSelection(null);
      setScopeNodes([]);
      setCanvasUndo(null);
      setCheck(null);
      setSaved(loaded.source === 'mine' ? { id: loaded.id, yaml: toYaml(next), ...(next.layout ? { layout: layoutToYaml(next) } : {}) } : null);
      setNotice(loaded.source === 'mine' ? `«${id}» 를 불러왔습니다` : `«${id}» 는 기본 제공 그래프입니다 — id 를 바꿔 내 그래프로 저장하세요`);
      fitSoon();
    } catch (error) {
      setEditError(`불러오기 실패: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  }

  const selectedNode = selection?.type === 'node' ? graph.nodes.find((node) => node.id === selection.id) ?? null : null;
  const selectedEdge = selection?.type === 'edge' ? graph.edges[selection.index] ?? null : null;
  const graphIssues = issues.filter((issue) => !issue.nodeId);
  const checkLine = busy === 'validate' ? null : current;
  const idRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (!graph.graphId) idRef.current?.focus(); }, [graph.graphId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-graph-id={graph.graphId} aria-label="그래프 만들기">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
        <label className="flex items-center gap-1 text-muted-foreground">그래프 id
          <input ref={idRef} aria-label="그래프 id" value={graph.graphId} disabled={navigation} spellCheck={false} placeholder="예: my-graph" autoCapitalize="off" autoCorrect="off"
            onChange={(event) => edit((current) => setGraphId(current, event.target.value))}
            className="w-36 rounded border border-border bg-background px-2 py-1 font-mono text-foreground" />
        </label>
        <button type="button" onClick={() => { setFile(null); setCanvasUndo(null); setScopeNodes([]); setGraph(emptyGraph('')); setLoadedSteps(undefined); setPackOverrides({}); setSavedSteps(null); setSelection(null); setCheck(null); setSaved(null); setNotice(null); setEditError(null); }}
          className="rounded border border-border px-2 py-1">새 그래프</button>
        {client && (
          <select aria-label="그래프 불러오기" value="" disabled={busy !== null} onChange={(event) => { void load(event.target.value); }}
            className="max-w-[10rem] rounded border border-border bg-background px-1 py-1">
            <option value="">불러오기…</option>
            {graphs.map((entry) => <option key={entry.id} value={entry.id}>{entry.id}{entry.source === 'mine' ? ' · 내 그래프' : ''}</option>)}
          </select>
        )}
        {desktop && <button type="button" disabled={busy !== null} onClick={() => { void openFile(); }} className="rounded border border-border px-2 py-1">{t('Open weave file…')}</button>}
        {file && <span className="text-muted-foreground">{file.name}</span>}
        {file?.film && <button type="button" data-el="weave.back-to-film" disabled={busy !== null} onClick={() => { void backToFilm(); }}
          className="rounded border border-primary px-2 py-1 font-medium text-primary disabled:opacity-50">{file.text === yaml ? t('Back to the film') : t('Save and go back to the film')}</button>}
        <span className="text-muted-foreground">{context.saved ? `저장됨${saved?.version !== undefined ? ` · v${saved.version}` : ''}` : saved?.id === graph.graphId ? '저장 안 된 변경' : '아직 저장 안 함'}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" onClick={undoCanvasAction} disabled={navigation || !canvasUndo} className="rounded border border-border px-2 py-1 disabled:opacity-50">{t('Undo canvas action')}</button>
          {scopeNodes.length > 0 && !navigation && <>
            <button type="button" onClick={() => selectionAction('copy')} className="rounded border border-border px-2 py-1">{t('Copy selection')}</button>
            <input ref={unitNameRef} aria-label={t('Unit name')} placeholder={t('Unit name')} className="w-28 rounded border border-border bg-background px-2 py-1" />
            <button type="button" onClick={() => selectionAction('group')} className="rounded border border-border px-2 py-1">{t('Group selection')}</button>
            <button type="button" onClick={() => selectionAction('delete')} className="rounded border border-border px-2 py-1">{t('Delete selection')}</button>
          </>}
          {units.length > 0 && (
            <button type="button" data-testid="toggle-units" onClick={toggleUnitView}
              title="모든 묶음을 한 그래프에 펼치거나(통합 보기), 묶음마다 노드 하나로 절습니다(접은 보기)"
              className="rounded border border-border px-2 py-1">
              {collapsedUnits.size === units.length ? '묶음 펼치기 (통합 보기)' : '묶음 접기'}
            </button>
          )}
          <button type="button" onClick={() => { void runCheck(); }} disabled={busy !== null}
            title={client ? '저장하지 않고 서버의 그래프 로더로 검증합니다' : 'Daemon 연결이 없어 로컬 검사만 합니다'}
            className="rounded border border-border px-3 py-1 disabled:opacity-50">{busy === 'validate' ? '검증 중…' : '검증'}</button>
          <button type="button" onClick={() => { void save(); }} disabled={busy !== null || (!file && (!client || context.saved))}
            className="rounded bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50">{busy === 'save' ? '저장 중…' : '저장'}</button>
          {renderActions?.(context)}
        </div>
      </div>
      {checkLine && (checkLine.issues.length === 0 ? (
        <p role="status" data-testid="graph-check-line" className="border-b border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-sm font-medium text-emerald-500">
          ✓ 검증 통과{checkLine.server ? '' : ' (로컬 검사 — Daemon 연결 없음)'}
        </p>
      ) : (
        <div role="alert" data-testid="graph-check-line" className="border-b border-red-500/40 bg-red-500/10 px-3 py-1.5 text-sm text-red-500">
          <p className="font-medium">✗ {checkLine.from === 'save' ? '저장 실패' : '검증 실패'} {checkLine.issues.length}건</p>
          <ul className="mt-0.5 list-disc pl-5 text-xs">
            {checkLine.issues.map((issue, index) => <li key={index}>{issue.nodeId ? <span className="font-mono">{issue.nodeId}: </span> : null}{issue.message}</li>)}
          </ul>
        </div>
      ))}
      {(editError || notice) && (
        <p role={editError ? 'alert' : 'status'} className={`border-b border-border px-3 py-1 text-xs ${editError ? 'text-red-500' : 'text-emerald-500'}`}>{editError ?? notice}</p>
      )}
      <div data-testid="canvas-comfort-bar" className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
        <div className="flex items-center gap-1">
          <input ref={searchRef} type="search" aria-label={t('Search nodes')} data-testid="canvas-search-input"
            placeholder={t('Search nodes… (Cmd/Ctrl+F)')} value={searchQuery}
            onChange={(event) => updateSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') { event.preventDefault(); stepSearch(event.shiftKey ? -1 : 1); }
              else if (event.key === 'Escape') { setSearchQuery(''); }
            }}
            className="w-44 rounded border border-border bg-background px-2 py-1 text-foreground" />
          {searchActive && (
            <>
              <span data-testid="canvas-search-count" className="text-muted-foreground">
                {searchMatches.length > 0 ? `${(searchIndex % searchMatches.length) + 1}/${searchMatches.length}` : t('0 matches')}
              </span>
              <button type="button" aria-label={t('Previous match')} disabled={searchMatches.length === 0} onClick={() => stepSearch(-1)}
                className="rounded border border-border px-1.5 py-0.5 disabled:opacity-50">{t('Prev')}</button>
              <button type="button" aria-label={t('Next match')} disabled={searchMatches.length === 0} onClick={() => stepSearch(1)}
                className="rounded border border-border px-1.5 py-0.5 disabled:opacity-50">{t('Next')}</button>
              <button type="button" aria-label={t('Clear search')} onClick={() => setSearchQuery('')}
                className="rounded border border-border px-1.5 py-0.5">{t('Clear')}</button>
            </>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('Align nodes')}>
          <button type="button" data-testid="canvas-align-left" disabled={!canAlignSelected} onClick={() => runAlign('left')}
            title={t('Align selected nodes left')} className="rounded border border-border px-2 py-0.5 disabled:opacity-50">{t('Align left')}</button>
          <button type="button" data-testid="canvas-align-center" disabled={!canAlignSelected} onClick={() => runAlign('center')}
            title={t('Align selected nodes center')} className="rounded border border-border px-2 py-0.5 disabled:opacity-50">{t('Align center')}</button>
          <button type="button" data-testid="canvas-align-top" disabled={!canAlignSelected} onClick={() => runAlign('top')}
            title={t('Align selected nodes top')} className="rounded border border-border px-2 py-0.5 disabled:opacity-50">{t('Align top')}</button>
          <button type="button" data-testid="canvas-align-middle" disabled={!canAlignSelected} onClick={() => runAlign('middle')}
            title={t('Align selected nodes middle')} className="rounded border border-border px-2 py-0.5 disabled:opacity-50">{t('Align middle')}</button>
          <button type="button" data-testid="canvas-auto-align" disabled={navigation || graph.nodes.length < 2} onClick={runAutoAlign}
            title={t('Auto-align all nodes (Shift+Alt+T)')} className="rounded border border-border px-2 py-0.5 disabled:opacity-50">{t('Auto-align')}</button>
        </div>
        {minimapEligible && (
          <button type="button" data-testid="canvas-minimap-toggle" aria-pressed={minimapVisible} onClick={() => setMinimapHidden((hidden) => !hidden)}
            className="ml-auto rounded border border-border px-2 py-0.5">
            {minimapVisible ? t('Hide minimap') : t('Show minimap')}
          </button>
        )}
      </div>
      {units.length > 0 && (
        <div data-testid="unit-view-bar" className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
          {enteredUnit !== null ? (
            <nav aria-label="묶음 위치" data-testid="unit-breadcrumb" className="flex items-center gap-1">
              <button type="button" onClick={() => { setCollapsedUnits(new Set(units)); setEnteredUnit(null); }}
                title="모든 묶음을 접어 돌아갑니다" className="font-mono text-muted-foreground hover:underline">
                {graph.graphId || '그래프'}
              </button>
              <span aria-hidden className="text-muted-foreground">›</span>
              <span className="font-mono font-semibold text-foreground">▣ {enteredUnit}</span>
            </nav>
          ) : (
            <span className="text-muted-foreground">
              {navigation ? '접은 보기 — 묶음을 눌러 안쪽 그래프를 여세요 (편집은 통합 보기에서)' : '통합 보기 — 모든 묶음이 한 그래프에 펼쳐 있습니다'}
            </span>
          )}
          <span className="ml-auto text-muted-foreground">묶음 {units.length} · 접힘 {collapsedUnits.size}</span>
        </div>
      )}
      <datalist id="graph-canvas-outcomes">{OUTCOME_SUGGESTIONS.map((name) => <option key={name} value={name} />)}</datalist>
      {units.length > 0 && <nav aria-label="유닛 보기" className="sr-only">
        <button type="button" aria-label="부모 그래프" onClick={() => { setEnteredUnit(null); setSelection(null); fitSoon(); }}>{graph.graphId || '부모'}</button>
        {enteredUnit && <span>› <span>{enteredUnit}</span></span>}
        <button type="button" data-testid="editor-toggle-units" onClick={toggleUnitView}>{collapsedUnits.size === units.length ? '묶음 펼치기 (통합 보기)' : '묶음 접기'}</button>
      </nav>}
      <div className={`flex min-h-0 flex-1 flex-col ${wizardMode ? '' : 'min-[900px]:flex-row'}`}>
        <aside aria-label="노드 팔레트" className={wizardMode ? 'flex shrink-0 items-center gap-2 border-b border-border px-2 py-1.5' : 'shrink-0 border-b border-border p-2 min-[900px]:w-44 min-[900px]:overflow-y-auto min-[900px]:border-b-0 min-[900px]:border-r'}>
          <p className={`text-[11px] text-muted-foreground ${wizardMode ? 'shrink-0' : 'mb-1'}`}>{wizardMode ? '눌러서 추가' : <><span className="min-[900px]:hidden">눌러서 추가</span><span className="hidden min-[900px]:inline">끌어 놓거나 눌러서 추가</span></>}</p>
          <ul className={wizardMode ? 'flex min-w-0 gap-1 overflow-x-auto' : 'flex gap-1 overflow-x-auto min-[900px]:flex-col min-[900px]:overflow-visible'}>
            {palette.filter((entry, index) => palette.findIndex((candidate) => candidate.kind === entry.kind) === index).map((entry) => (
              <li key={`${entry.plugin ?? 'core'}:${entry.kind}`} className="shrink-0">
                <button type="button" draggable={!navigation} disabled={navigation} title={entry.description ? t(entry.description) : entry.kind}
                  aria-label={`${nodeKindName(entry.kind, t)} 노드 추가`}
                  onDragStart={(event) => { event.dataTransfer.setData(KIND_MIME, entry.kind); event.dataTransfer.effectAllowed = 'copy'; }}
                  onClick={() => addKind(entry.kind)}
                  className="flex w-full items-center gap-1 rounded border border-border bg-background px-2 py-1.5 text-left text-xs hover:bg-muted"
                  style={{ borderLeft: `4px solid ${KIND_COLORS[entry.kind] ?? '#64748b'}` }}>
                  <span aria-hidden>＋</span>{nodeKindName(entry.kind, t)}
                  {entry.plugin && palette.filter((item) => item.kind === entry.kind && item.plugin).length === 1 && <small className="rounded bg-accent/15 px-1 text-accent">{entry.plugin}</small>}
                </button>
              </li>
            ))}
            <li className="shrink-0">
              <button type="button" draggable={!navigation} disabled={navigation} data-el="weave.palette.design" aria-label={t('Add Design node')}
                onDragStart={(event) => { event.dataTransfer.setData(DESIGN_MIME, 'design'); event.dataTransfer.effectAllowed = 'copy'; }}
                onClick={() => addDesign()} className="flex w-full flex-col items-start rounded border border-border bg-background px-2 py-1.5 text-left text-xs hover:bg-muted">
                <span>＋ {t(designCard.label)}</span><small>{t(designCard.cost)}</small><small>{designCard.connect && t(designCard.connect)}</small>
              </button>
            </li>
            <li className="shrink-0">
              <button type="button" draggable={!navigation} disabled={navigation} data-el="weave.palette.video" aria-label={t('Add Video node')}
                onDragStart={(event) => { event.dataTransfer.setData(VIDEO_MIME, 'video'); event.dataTransfer.effectAllowed = 'copy'; }}
                onClick={() => addVideo()} className="flex w-full flex-col items-start rounded border border-border bg-background px-2 py-1.5 text-left text-xs hover:bg-muted">
                <span>＋ {t(videoCard.label)}</span><small>{t(videoCard.cost)}</small><small>{videoCard.connect && t(videoCard.connect)}</small>
              </button>
            </li>
            {screenCard && <li className="shrink-0">
              <button type="button" disabled={navigation} title={screenCard.description} data-el="weave.palette.screen-action"
                aria-label={`${screenCard.label} 노드 추가`} onClick={addScreenAction}
                className="flex w-full items-center gap-1 rounded border border-border bg-background px-2 py-1.5 text-left text-xs hover:bg-muted"
                style={{ borderLeft: `4px solid ${KIND_COLORS[screenCard.kind] ?? '#64748b'}` }}>
                <span aria-hidden>＋</span>{screenCard.label}
              </button>
            </li>}
          </ul>
        </aside>
        <div className={wizardMode ? 'flex min-h-0 flex-1 flex-col min-[900px]:flex-row' : 'contents'}>
        <section ref={canvasRef} aria-label="그래프 캔버스" className={`relative h-[56vh] min-h-[300px] shrink-0 bg-background min-[900px]:h-auto min-[900px]:min-w-0 min-[900px]:flex-1`}
          onDragOver={(event) => {
            if (Array.from(event.dataTransfer.types).some(type => type === KIND_MIME || type === DESIGN_MIME || type === VIDEO_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
          }}
          onDrop={(event) => {
            if (!navigation && event.dataTransfer.getData(VIDEO_MIME)) {
              event.preventDefault();
              const at = flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? { x: 40, y: 40 };
              addVideo({ x: at.x - 85, y: at.y - 30 });
              return;
            }
            if (!navigation && event.dataTransfer.getData(DESIGN_MIME)) {
              event.preventDefault();
              const at = flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? { x: 40, y: 40 };
              addDesign({ x: at.x - 85, y: at.y - 30 });
              return;
            }
            const kind = event.dataTransfer.getData(KIND_MIME);
            if (navigation || !kind || !kinds.includes(kind)) return;
            event.preventDefault();
            const at = flowRef.current?.screenToFlowPosition({ x: event.clientX, y: event.clientY }) ?? { x: 40, y: 40 };
            addKind(kind, { x: at.x - 85, y: at.y - 30 });
          }}>
          {graph.nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6 text-center text-sm text-muted-foreground">
              빈 캔버스입니다. 팔레트에서 노드를 끌어 놓거나 눌러서 추가하세요.
            </div>
          )}
          <ReactFlow nodes={flowNodes} edges={flowEdges} nodeTypes={NODE_TYPES} edgeTypes={TIDY_EDGE_TYPES}
            onInit={(instance) => { flowRef.current = instance; }}
            nodesDraggable={!navigation} nodesConnectable={!navigation} selectNodesOnDrag={false}
            selectionOnDrag={!navigation} panOnDrag={[1, 2]}
            onNodesChange={onNodesChange}
            onNodeDragStop={() => { draggingSelection.current = false; }}
            onSelectionDragStop={() => { draggingSelection.current = false; }}
            onConnect={(connection: Connection) => {
              if (navigation || !connection.source || !connection.target || !graph.nodes.some((node) => node.id === connection.source) || !graph.nodes.some((node) => node.id === connection.target)) return;
              edit((current) => connect(current, connection.source, connection.target, defaultOutcome(current, connection.source)));
            }}
            onNodeMouseEnter={(_event, node) => { setHovered(node.id); restedSince.current = Date.now(); }}
            onNodeMouseLeave={() => {
              if (hovered && restedSince.current !== null && Date.now() - restedSince.current >= POINT_REST_MS) setPointed(hovered);
              restedSince.current = null;
              setHovered(null);
            }}
            onNodeDragStart={() => { restedSince.current = null; }}
            onNodeClick={(event, node) => {
              if (node.type === 'groupBox') return;
              if (isGroupNodeId(node.id) && !graph.nodes.some((entry) => entry.id === node.id)) { openUnit(node.id.slice(GROUP_NODE_PREFIX.length)); return; }
              selectNode(node.id, event.shiftKey || event.metaKey || event.ctrlKey);
              if (nodeStatus?.[node.id] === 'failed') onFailedNodeClick?.(node.id);
            }}
            onEdgeClick={(_event, edge) => {
              if (navigation) return;
              setScopeNodes([]);
              const projected = viewGraph.edges[Number(edge.id.slice(1))];
              const index = projected ? graph.edges.findIndex((candidate) => candidate.from === projected.from && candidate.to === projected.to && candidate.outcome === projected.outcome) : -1;
              if (index >= 0) setSelection({ type: 'edge', index });
            }}
            onPaneClick={() => { setSelection(null); setScopeNodes([]); setPointed(null); }}
            deleteKeyCode={null} fitView fitViewOptions={{ padding: 0.12, maxZoom: 1.1, minZoom: wizardMode ? WIZARD_FIT_MIN_ZOOM : FIT_MIN_ZOOM }}
            minZoom={0.3} maxZoom={1.5} className="!bg-background" style={CANVAS_CONTROL_TOKENS}>
            <Background />
            <Controls showInteractive={false} position="bottom-left" />
            {minimapVisible && <MiniMap position="bottom-right" pannable zoomable bgColor="#16171c" maskColor="rgba(12, 12, 14, 0.6)" nodeColor="#7188a5" />}
          </ReactFlow>
        </section>
        {!navigation && (!wizardMode || selection) && (
        <aside aria-label="속성" className="shrink-0 overflow-y-auto border-t border-border p-3 text-xs min-[900px]:w-72 min-[900px]:border-l min-[900px]:border-t-0">
          {(operations.owner || operations.trigger || operations.handlers.length > 0 || operations.commands.length > 0) && (
            <section aria-label={t('Operations weave')} data-testid="operations-weave-summary" className="mb-3 border-b border-border pb-3">
              <h2 className="text-sm font-semibold">{t('Operations weave')}</h2>
              {operations.owner && <p data-testid="operations-owner"><strong>{t('Owner')}:</strong> {operations.owner}</p>}
              {operations.trigger && <p data-testid="operations-trigger" className="break-words"><strong>{t('Trigger')}:</strong> {operations.trigger}</p>}
              {operations.handlers.length > 0 && <p data-testid="operations-handlers" className="break-words"><strong>{t('Handlers')}:</strong> {operations.handlers.join(', ')}</p>}
              {operations.commands.length > 0 && <p data-testid="operations-commands" className="break-words"><strong>{t('Commands')}:</strong> {operations.commands.join(', ')}</p>}
            </section>
          )}
          {selectedNode ? (
            <NodePanel key={selectedNode.id} graph={graph} nodeId={selectedNode.id} palette={palette} known={known}
              issues={issues.filter((issue) => issue.nodeId === selectedNode.id)}
              linkTarget={linkTarget} linkOutcome={linkOutcome} setLinkTarget={setLinkTarget} setLinkOutcome={setLinkOutcome}
              onEdit={edit}
              onRenamed={(id) => setSelection({ type: 'node', id })}
              onRemoved={() => setSelection(null)} installedPacks={installedPacks} effectiveSteps={effectiveSteps}
              onKnowledgePackChange={(packId) => { setPackOverrides((current) => ({ ...current, [selectedNode.id]: packId })); onKnowledgePackChange?.(packId); }}
              bodyBrain={bodyBrain} />
          ) : selectedEdge && selection?.type === 'edge' ? (
            <div className="flex flex-col gap-2">
              <h2 className="text-sm font-semibold">간선 <span className="font-mono">{selectedEdge.from} → {selectedEdge.to}</span></h2>
              <label className="flex flex-col gap-1 text-muted-foreground">결과 이름 (비우면 조건 없이 이어짐)
                <input aria-label="간선 결과" list="graph-canvas-outcomes" value={selectedEdge.outcome} placeholder="예: pass · fail"
                  onChange={(event) => edit((current) => updateEdge(current, selection.index, { outcome: event.target.value }))}
                  className="rounded border border-border bg-background px-2 py-1 font-mono text-foreground" />
              </label>
              <button type="button" onClick={() => { edit((current) => removeEdge(current, selection.index)); setSelection(null); }}
                className="self-start rounded border border-red-500 px-2 py-1 text-red-500">간선 삭제</button>
            </div>
          ) : (
            <div className="flex flex-col gap-2 text-muted-foreground">
              <h2 className="text-sm font-semibold text-foreground">속성</h2>
              <p>노드를 누르면 id·종류·레시피를 고칠 수 있습니다. 노드 오른쪽 점을 다른 노드로 끌거나, 노드를 고른 뒤 «다음 노드 연결» 로 간선을 잇습니다.</p>
              <p>노드 {graph.nodes.length} · 간선 {graph.edges.length}{graph.entry ? ` · 시작 ${graph.entry}` : ''}</p>
            </div>
          )}
          {graphIssues.length > 0 && (
            <ul aria-label="그래프 오류" className="mt-3 flex flex-col gap-1 border-t border-border pt-2">
              {graphIssues.map((issue, index) => <li key={index} className="text-red-500">{issue.message}</li>)}
            </ul>
          )}
          <details className="mt-3 border-t border-border pt-2">
            <summary className="cursor-pointer text-muted-foreground">YAML 보기</summary>
            <pre aria-label="그래프 YAML" className="mt-2 max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-[11px] text-foreground">{yaml}</pre>
          </details>
        </aside>
        )}
        </div>
      </div>
      <p className="shrink-0 px-3 py-1 text-[11px] text-muted-foreground">배선도 디자인: <a href="https://malfoy-meme-making.vercel.app/wiring/index.html" target="_blank" rel="noopener noreferrer" className="underline">공냥이 AI 실험실</a></p>
    </div>
  );
}

/** What a person writes in a film shot. */
const SHOT_FIELDS = { action: 'What happens', prompt: 'Words for the picture', vo: 'Words that are spoken' } as const;

function NodePanel({
  graph, nodeId, palette, known, issues, linkTarget, linkOutcome, setLinkTarget, setLinkOutcome, onEdit, onRenamed, onRemoved,
  installedPacks, effectiveSteps, onKnowledgePackChange, bodyBrain,
}: {
  graph: CanvasGraph;
  nodeId: string;
  palette: GraphKindEntry[];
  /** Every known kind (the saved node's own kind is found even when the palette hides it). */
  known?: GraphKindEntry[];
  issues: CanvasIssue[];
  linkTarget: string;
  linkOutcome: string | null;
  setLinkTarget: (value: string) => void;
  setLinkOutcome: (value: string | null) => void;
  onEdit: (change: (current: CanvasGraph) => CanvasGraph) => void;
  onRenamed: (id: string) => void;
  onRemoved: () => void;
  installedPacks?: Array<{ id: string; title: string }>;
  effectiveSteps?: GraphWizardSteps;
  onKnowledgePackChange?: (packId: string) => void;
  /** CANVAS-NODE-BODY-BRAIN — inheritance sources ⊕ choices for the node panel's «몸·두뇌» fold. */
  bodyBrain?: NodeBodyBrainContext;
}) {
  const t = useWords();
  const node = graph.nodes.find((entry) => entry.id === nodeId)!;
  const [draftId, setDraftId] = useState(node.id);
  const [renameError, setRenameError] = useState<string | null>(null);
  const targets = graph.nodes.filter((entry) => entry.id !== nodeId).map((entry) => entry.id);
  const target = targets.includes(linkTarget) ? linkTarget : (targets[0] ?? '');
  const outcome = linkOutcome ?? defaultOutcome(graph, nodeId);
  const kindEntry = (known ?? palette).find((entry) => entry.kind === node.kind);
  const providers = [...new Set(palette.filter((entry) => entry.kind === node.kind && entry.plugin).map((entry) => entry.plugin!))];
  const config = node.extra?.with;
  const withConfig = config && typeof config === 'object' && !Array.isArray(config) ? config as Record<string, unknown> : {};
  const provider = typeof withConfig.provider === 'string' ? withConfig.provider : '';
  const outgoing = graph.edges.map((edge, index) => ({ edge, index })).filter(({ edge }) => edge.from === nodeId);

  function commitRename() {
    const next = draftId.trim();
    if (next === node.id) return;
    try {
      updateNode(graph, node.id, { id: next });
      onEdit((current) => updateNode(current, node.id, { id: next }));
      setRenameError(null);
      onRenamed(next);
    } catch (error) {
      setRenameError(error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">노드 <span className="font-mono">{node.id}</span></h2>
      {node.extra?.requires === 'atelier.storyboard-shot@1' && (() => {
        const args = node.extra.with as Record<string, unknown>;
        const shot = args?.shot as Record<string, unknown> | undefined;
        if (!shot) return null;
        return <section aria-label={t('Film shot')}>
          {(['action', 'prompt', 'vo'] as const).map(field => <label key={field} className="flex flex-col gap-1">{t(SHOT_FIELDS[field])}
            <textarea aria-label={t(`Shot ${field}`)} value={typeof shot[field] === 'string' ? shot[field] as string : ''}
              onChange={event => { const value = event.target.value; onEdit(current => {
                const existing = current.nodes.find(n => n.id === nodeId)!;
                const withArgs = existing.extra!.with as Record<string, unknown>;
                return updateNode(current, nodeId, { extra: { ...existing.extra, with: { ...withArgs, shot: { ...(withArgs.shot as object), [field]: value } } } });
              }); }} />
          </label>)}
          <details><summary>{t('All shot fields')}</summary><pre>{JSON.stringify(shot, null, 2)}</pre></details>
        </section>;
      })()}
      <label className="flex flex-col gap-1 text-muted-foreground">id
        <input aria-label="노드 id" value={draftId} spellCheck={false}
          onChange={(event) => setDraftId(event.target.value)}
          onBlur={commitRename}
          onKeyDown={(event) => { if (event.key === 'Enter') commitRename(); }}
          className="rounded border border-border bg-background px-2 py-1 font-mono text-foreground" />
      </label>
      {renameError && <p role="alert" className="text-red-500">{renameError}</p>}
      <label className="flex flex-col gap-1 text-muted-foreground">{t('Kind of step')}
        <select aria-label="노드 kind" value={node.kind} onChange={(event) => onEdit((current) => updateNode(current, nodeId, { kind: event.target.value }))}
          className="rounded border border-border bg-background px-1 py-1 text-foreground">
          {!kindEntry && <option value={node.kind}>{nodeKindName(node.kind, t)} (팔레트에 없음)</option>}
          {palette.filter((entry, index) => palette.findIndex((candidate) => candidate.kind === entry.kind) === index).map((entry) => <option key={entry.kind} value={entry.kind}>{nodeKindName(entry.kind, t)}</option>)}
        </select>
      </label>
      {providers.length > 1 && <label className="flex flex-col gap-1 text-muted-foreground">{t('Provider')}
        <select aria-label={t('Provider')} value={provider} onChange={(event) => {
          const selected = event.target.value;
          onEdit((current) => {
            const target = current.nodes.find((item) => item.id === nodeId);
            if (!target) return current;
            const existing = target.extra?.with;
            const values = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing as Record<string, unknown> : {};
            const next = { ...values };
            if (selected) next.provider = selected; else delete next.provider;
            const extra = { ...target.extra };
            if (Object.keys(next).length) extra.with = next; else delete extra.with;
            return updateNode(current, nodeId, { extra });
          });
        }} className="rounded border border-border bg-background px-1 py-1 text-foreground">
          <option value="">{t('Select a provider')}</option>
          {provider && !providers.includes(provider) && <option value={provider} disabled>{t('{name} (not installed)', { name: provider })}</option>}
          {providers.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>}
      {kindEntry?.description && <p className="text-[11px] text-muted-foreground">{t(kindEntry.description)}</p>}
      {installedPacks && effectiveSteps?.[nodeId]?.step === 'knowledge-rag' && <label className="flex flex-col gap-1 text-muted-foreground">지식(RAG) 팩
        <select aria-label="지식(RAG) 팩" value={effectiveSteps[nodeId]?.arg ?? ''}
          onChange={(event) => onKnowledgePackChange?.(event.target.value)}
          className="rounded border border-border bg-background px-1 py-1 text-foreground">
          <option value="" disabled>팩 선택</option>
          {installedPacks.map((pack) => <option key={pack.id} value={pack.id}>{pack.title} ({pack.id})</option>)}
        </select>
      </label>}
      <label className="flex flex-col gap-1 text-muted-foreground">{t('Recipe')}
        <input aria-label="recipe" value={node.recipe} spellCheck={false}
          onChange={(event) => onEdit((current) => updateNode(current, nodeId, { recipe: event.target.value }))}
          className="rounded border border-border bg-background px-2 py-1 font-mono text-foreground" />
      </label>
      <label className="flex flex-col gap-1 text-muted-foreground">최대 방문 (max_visits)
        <input aria-label="max_visits" type="number" min={1} step={1} value={node.maxVisits}
          onChange={(event) => onEdit((current) => updateNode(current, nodeId, { maxVisits: Number(event.target.value) }))}
          className="w-24 rounded border border-border bg-background px-2 py-1 text-foreground" />
      </label>
      <label className="flex items-center gap-2 text-foreground">
        <input type="checkbox" aria-label="끝 노드" checked={graph.terminals.includes(nodeId)}
          onChange={(event) => onEdit((current) => setTerminal(current, nodeId, event.target.checked))} />
        끝 노드 (여기서 실행이 끝남)
      </label>
      <div className="flex flex-wrap gap-2">
        {graph.entry === nodeId
          ? <span className="rounded bg-emerald-500/15 px-2 py-1 text-emerald-500">시작 노드</span>
          : <button type="button" onClick={() => onEdit((current) => setEntry(current, nodeId))} className="rounded border border-border px-2 py-1">시작 노드로</button>}
        <button type="button" onClick={() => { onEdit((current) => removeNode(current, nodeId)); onRemoved(); }}
          className="rounded border border-red-500 px-2 py-1 text-red-500">노드 삭제</button>
      </div>
      <NodeBodyBrainFold node={node.extra ?? {}} kind={node.kind} context={bodyBrain}
        onPick={(choice) => onEdit((current) => setCanvasNodeBodyBrain(current, nodeId, choice))} />
      <label className="flex flex-col gap-1 border-t border-border pt-2 text-muted-foreground">실패 시 다음 노드
        <select aria-label="실패 시 다음 노드" value={failTarget(graph, nodeId) ?? ''}
          onChange={(event) => onEdit((current) => setFailTarget(current, nodeId, event.target.value || null))}
          className="rounded border border-border bg-background px-1 py-1 font-mono text-foreground">
          <option value="">선택 안 함</option>
          {targets.map((id) => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>
      <fieldset className="mt-1 flex flex-col gap-1 border-t border-border pt-2">
        <legend className="text-muted-foreground">다음 노드 연결</legend>
        {targets.length === 0 ? <p className="text-muted-foreground">이을 다른 노드가 없습니다.</p> : (
          <div className="flex flex-wrap items-center gap-1">
            <select aria-label="연결할 노드" value={target} onChange={(event) => setLinkTarget(event.target.value)}
              className="rounded border border-border bg-background px-1 py-1 font-mono text-foreground">
              {targets.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
            <input aria-label="연결 결과" list="graph-canvas-outcomes" value={outcome} placeholder="결과(비우면 조건 없음)" onChange={(event) => setLinkOutcome(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                onEdit((current) => connect(current, nodeId, target, outcome));
                setLinkOutcome(null);
              }}
              className="w-24 rounded border border-border bg-background px-2 py-1 font-mono text-foreground" />
            <button type="button" onClick={() => { onEdit((current) => connect(current, nodeId, target, outcome)); setLinkOutcome(null); }}
              className="rounded border border-border px-2 py-1">연결</button>
          </div>
        )}
        {outgoing.length > 0 && (
          <ul className="flex flex-col gap-1">
            {outgoing.map(({ edge, index }) => (
              <li key={index} className="flex items-center gap-2 font-mono">
                <span>→ {edge.to}{edge.outcome ? ` (${edge.outcome})` : ''}</span>
                <button type="button" aria-label={`${edge.to} 간선 삭제`} onClick={() => onEdit((current) => removeEdge(current, index))}
                  className="rounded px-1 text-red-500 hover:bg-red-500/10">삭제</button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      {issues.length > 0 && (
        <ul aria-label="노드 오류" className="flex flex-col gap-1 border-t border-border pt-2">
          {issues.map((issue, index) => <li key={index} className="text-red-500">{issue.message}</li>)}
        </ul>
      )}
    </div>
  );
}

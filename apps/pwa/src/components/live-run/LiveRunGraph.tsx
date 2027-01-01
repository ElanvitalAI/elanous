'use client';

// HARNESS-RUN-LIVE-GRAPH (0.2.21 · «하니스가 돌아가는 장면을 그래프 편집기 형태로»).
// 런 하나를 확대해서 «실제 노드·간선이 도는 장면»을 그린다 — 그래프는 «하나»다: 그 런의 그래프(YAML)가 선언한 노드를
// 전부 그리고(입구·대기열·저작·배치·착지·실패 쪽 노드가 선언되면 그것도), 원장에 사건이 없는 노드는 «기록 없음»으로 흐리게 둔다.
// 배치·간선은 편집기와 같다(`runGraphToFlow` · `graph-edge-route` 의 깔끔한 간선).
// 데이터 = GET /v1/harness/run-traversal (원장 `pipeline-node-entry` ⊕ 노드별 결과 사건) ⊕ GET /v1/graphs/<graphId>.
// 도는 런은 4초마다 다시 읽어 «라이브»로 따라가고, 끝난 런은 재생(1×·4×·16×)한다.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BaseEdge, Background, Controls, EdgeLabelRenderer, Handle, Position, ReactFlow, type EdgeProps, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './live-run-stage.css';
import '@/components/workflows/node-status.css';
import '@/lib/graph-wiring.css';
import { useNexusClient } from '@/nexus/hooks/use-nexus-context';
import type { HarnessRunTraversal, RunGraphDetail } from '@/nexus/client';
import { applyRunGraphEvents, RUN_NODE_WIDTH, runGraphToFlow, type RunGraphNodeData } from '@/lib/run-graph-flow';
import { EDGE_FAMILY_COLOR, hoverFocus, WIRING_STYLE, wiringEdgeStyle } from '@/lib/graph-edge-route';
import type { TidyEdgeData } from '@/components/workflows/TidyEdge';
import { durationLabel, kstClock, replayDelayMs, sceneAt, type LiveNodeState, type SceneEdge, type TraversalStep } from '@/lib/live-run-scene';
import { graphFromSteps, mergeWalked, runStatusLabel } from '@/lib/live-run-view';
import { liveRunMetricCells } from '@/lib/live-run-metrics';
import { failureRepairEvidence, liveRunStageMetrics, mcpEdgeDirection, nodeBirthsBetweenSteps, stageNodeResourceBadges, unorderableGraphEventCount, visibleRunAtCursor } from '@/lib/live-run-stage';
import { aggregateGroupState, collapseGroups, GROUP_NODE_PREFIX, groupBoxes, groupNames, groupOf, isGroupNodeId, type GroupedRunGraph } from '@/components/editor/graph-groups';
import { GROUP_BOX_NODE_TYPES, type GroupBoxData } from '@/components/editor/GraphGroupBox';
import { ProvenanceBadge } from '@/components/provenance/ProvenanceBadge';
import { projectPwaProvenanceBadge } from '@/lib/provenance-badge';

const KIND_COLORS: Record<string, string> = {
  agent: '#3b82f6', gate: '#f59e0b', git: '#10b981', judge: '#a855f7',
  observe: '#06b6d4', hitl: '#f43f5e', subgraph: '#8b5cf6',
};
const STATE_RING: Record<LiveNodeState, string> = {
  pending: 'var(--border, #cbd5e1)', running: '#f59e0b', passed: 'var(--chart-2, #16a34a)', failed: 'var(--destructive, #ef4444)',
};
const STATE_WORD: Record<LiveNodeState, string> = { pending: '대기', running: '도는 중', passed: '통과', failed: '실패' };
const STATE_CLASS: Record<LiveNodeState, string> = {
  pending: 'workflow-node-status', running: 'workflow-node-status workflow-node-status-running',
  passed: 'workflow-node-status workflow-node-status-done', failed: 'workflow-node-status workflow-node-status-failed',
};
const SPEEDS = [1, 4, 16] as const;
const DEFAULT_SPEED = SPEEDS[1];
/** 좁은 화면(폰) 문턱 — 390px 실물 폭 판정은 이 값 하나로 한다(렌더 시험도 이 문턱을 잰다). */
const NARROW_VIEWPORT = 700;
/** 따라가기 배율 — 넓은 화면은 900px 기준 비율(바닥 0.78), 좁은 화면은 바닥을 0.72 로 낮춰 카드와 양옆 간선이 통째로 들어온다.
 *  카드 폭(RUN_NODE_WIDTH=190)은 간선 배선이 그 폭으로 미리 계산돼 있어 줄일 수 없다 — 대신 보이는 창을 넓힌다. */
export function followZoom(width: number): number {
  return Math.min(1, Math.max(width < NARROW_VIEWPORT ? 0.72 : 0.78, width / 900));
}

export function replayOverviewMinZoom(narrow: boolean): number | null {
  // Keep the readable follow-camera zoom on phones after replay; pan or seek to inspect the whole path.
  return narrow ? null : 0.5;
}

function recordedResource(value: string | readonly string[] | undefined): string {
  if (typeof value === 'string') return value.trim() || '기록 없음';
  const listed = value?.filter((item) => item.trim()).map((item) => item.trim()).join(', ');
  return listed || '기록 없음';
}

interface LiveNodeData extends RunGraphNodeData {
  state: LiveNodeState;
  /** The run is over and never entered this node — «기록 없음», not «대기». */
  unrecorded: boolean;
  visits: number;
  focused: boolean;
  adaptiveLabel?: string;
  stageMode?: boolean;
  birthActive?: boolean;
  resourceBadges?: string[];
}

function LiveNode({ data }: NodeProps) {
  const node = data as LiveNodeData;
  const provenance = node.provenance ? projectPwaProvenanceBadge(node.provenance.source) : null;
  return (
    <div data-testid={`live-node-${node.label}`} data-state={node.state}
      data-adaptive-event={node.adaptiveLabel} data-birth-active={node.birthActive ? 'true' : 'false'}
      className={`relative rounded-lg border-2 bg-surface px-3 py-2 shadow-sm transition-opacity duration-300 ${STATE_CLASS[node.state]} ${node.state === 'pending' ? node.unrecorded ? 'opacity-35' : 'opacity-60' : ''} ${node.adaptiveLabel ? 'animate-pulse ring-2 ring-primary/60' : ''} ${node.stageMode && node.birthActive ? 'live-node-birth' : ''}`}
      style={{ width: RUN_NODE_WIDTH, height: node.height, borderColor: STATE_RING[node.state], borderLeft: `5px solid ${KIND_COLORS[node.kind] ?? '#64748b'}`, outline: node.focused ? '2px solid var(--accent, #8b5cf6)' : undefined, outlineOffset: 3 }}>
      <Handle id="in" type="target" position={Position.Left} className="!pointer-events-none !opacity-0" />
      {/* 고정 폭 카드(RUN_NODE_WIDTH) 안에서 상태 말이 밀려나 잘리지 않게 — 종류 말이 대신 줄어든다. */}
      <div data-testid={`live-node-meta-${node.label}`} className="flex items-center gap-1 overflow-hidden text-[11px] text-text-tertiary">
        <span className="truncate">{node.kind === 'subgraph' ? '묶음 · 눌러서 펼치기' : node.kind}</span>
        {node.entry && <span className="shrink-0 rounded bg-success/15 px-1 text-success">시작</span>}
        {node.terminal && <span className="shrink-0 rounded bg-accent/15 px-1 text-accent">끝</span>}
        {node.adaptiveLabel && <span data-testid={`adaptive-event-${node.label}`} className="shrink-0 rounded bg-primary/15 px-1 text-primary animate-pulse">{node.adaptiveLabel}</span>}
        <span data-state-word className="ml-auto shrink-0 font-medium" style={{ color: STATE_RING[node.state] }}>{node.unrecorded ? '기록 없음' : STATE_WORD[node.state]}</span>
      </div>
      <div className="overflow-x-auto whitespace-nowrap font-mono text-sm font-semibold text-text-primary" title={node.label}>{isGroupNodeId(node.label) ? `▣ ${node.label.slice(GROUP_NODE_PREFIX.length)}` : node.label}</div>
      {node.stageMode && (
        <div data-testid={`live-node-resources-${node.label}`} title={node.resourceBadges?.join(' · ')} className="flex h-4 items-center gap-1 overflow-hidden whitespace-nowrap">
          {(node.resourceBadges ?? ['호스트 기록 없음', '모델 기록 없음']).slice(0, 3).map((badge) => <span key={badge} className="shrink-0 rounded-full border border-cyan-400/40 bg-cyan-400/10 px-1 text-[11px] leading-3 text-cyan-700 dark:text-cyan-200">{badge}</span>)}
        </div>
      )}
      {provenance && provenance.kind !== 'unbadged' ? (
        <div data-testid={`provenance-tag-${node.label}`} className="truncate text-[11px] text-amber-700 dark:text-amber-300">
          <ProvenanceBadge source={node.provenance?.source} />
        </div>
      ) : !node.stageMode ? <div className="truncate text-[11px] text-text-tertiary" title={node.recipe}>{node.recipe} · 최대 {node.maxVisits}회</div> : null}
      {node.visits > 1 && (
        <span data-testid={`visit-badge-${node.label}`} className="absolute -right-2 -top-2 rounded-full bg-amber-500 px-1.5 text-xs font-bold text-white shadow">×{node.visits}</span>
      )}
      <Handle id="out" type="source" position={Position.Right} className="!pointer-events-none !opacity-0" />
    </div>
  );
}

interface LiveEdgeData extends TidyEdgeData {
  taken: boolean;
  active: boolean;
  tokenKey: string;
  tokenMs: number;
  mcpDirection: ReturnType<typeof mcpEdgeDirection>;
  stageMode?: boolean;
}

/** Same pre-routed path as the editor's tidy edge; taken edges light up, untaken dim, the active one carries a token. */
function LiveEdge({ id, data, markerEnd, style }: EdgeProps) {
  const edge = data as LiveEdgeData | undefined;
  if (!edge?.route) return null;
  const { route } = edge;
  const color = edge?.stageMode && edge.mcpDirection === 'to-elanous' ? '#22d3ee'
    : edge?.stageMode && edge.mcpDirection === 'to-aside' ? '#f472b6'
      : edge?.stageMode && edge.mcpDirection === 'mcp' ? '#a78bfa' : EDGE_FAMILY_COLOR[route.family];
  const stroke = edge?.stageMode && edge.mcpDirection ? color : style?.stroke ?? color;
  const dashed = route.kind === 'back' || route.family === 'fallback';
  const dasharray = route.family === 'fallback' ? '8 4' : '6 4';
  return (
    <>
      <g data-testid={edge.taken ? `edge-token-${route.from}-${route.to}` : undefined}>
        <BaseEdge id={id} path={route.path} markerEnd={markerEnd}
          style={{ strokeWidth: edge.active ? 4 : edge.taken ? 3 : 1.5, opacity: edge.active || edge.taken ? 1 : 0.22, transition: 'opacity 300ms, stroke-width 300ms', ...(dashed ? { strokeDasharray: dasharray } : {}), ...style, ...(style?.stroke ? { opacity: 1 } : {}), stroke }} />
      </g>
      {edge.active && (
        <g key={edge.tokenKey} opacity={style?.opacity}>
          <circle r={7} fill={color} opacity={0.25}>
            <animateMotion dur={`${edge.tokenMs}ms`} fill="freeze" path={route.path} />
          </circle>
          <circle r={4.5} fill={color} stroke="var(--background, #fff)" strokeWidth={1.5}>
            <animateMotion dur={`${edge.tokenMs}ms`} fill="freeze" path={route.path} />
          </circle>
        </g>
      )}
      {route.label && (
        <EdgeLabelRenderer>
          <div className="nodrag nopan pointer-events-none absolute whitespace-nowrap rounded-full border px-1.5 font-mono text-[11px] leading-4"
            style={{
              transform: `translate(-50%, -50%) translate(${route.label.x}px, ${route.label.y}px)`, width: route.label.width, textAlign: 'center',
              borderColor: color, color, background: 'var(--background, #fff)', opacity: edge.active || edge.taken ? 1 : 0.35,
              fontWeight: edge.active ? 700 : 500,
              ...(style?.opacity !== undefined ? { opacity: style.opacity } : {}),
            }}>
            {route.label.text}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const NODE_TYPES = { live: LiveNode, ...GROUP_BOX_NODE_TYPES };
const EDGE_TYPES = { live: LiveEdge };
export function LiveRunGraph({ runId, initialFolded = false, clearFocusVersion = 0, onNodeSelect, stageMode = false }: {
  runId: string;
  /** `?units=folded` — start with every unit folded. */
  initialFolded?: boolean;
  /** Increment to clear embedded node focus and restore the complete graph view. */
  clearFocusVersion?: number;
  /** Let an embedding showcase open a ledger-backed evidence preview for a tapped node. */
  onNodeSelect?: (nodeId: string | null) => void;
  stageMode?: boolean;
}) {
  const client = useNexusClient();
  const traversal = useQuery({
    queryKey: ['harness-run-traversal', runId],
    queryFn: () => client.getHarnessRunTraversal(runId),
    refetchInterval: (query) => (query.state.data as HarnessRunTraversal | undefined)?.status === 'running' ? 4000 : false,
  });
  const run = traversal.data;
  const live = run?.status === 'running';
  const [mode, setMode] = useState<'live' | 'replay' | null>(null);
  const effectiveMode = mode ?? (live ? 'live' : 'replay');
  const [cursor, setCursor] = useState(-1);
  const [entering, setEntering] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(() => stageMode ? 4 : DEFAULT_SPEED);
  const [focus, setFocus] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const steps = useMemo(() => run?.steps ?? [], [run]);
  const visible = useMemo(() => stageMode
    ? visibleRunAtCursor({ steps, graphEvents: run?.graphEvents }, cursor, effectiveMode === 'live')
    : { steps: [...steps], graphEvents: [...(run?.graphEvents ?? [])] },
  [stageMode, steps, run?.graphEvents, cursor, effectiveMode]);
  const graphQuery = useQuery({
    queryKey: ['run-graph', run?.graphId],
    queryFn: () => client.getRunGraph(run!.graphId!),
    enabled: Boolean(run?.graphId),
    retry: false,
    staleTime: 60_000,
  });
  const graph: RunGraphDetail | null = useMemo(() => {
    if (!run) return null;
    const real = graphQuery.data;
    // 선언된 그래프를 그리고, 런이 선언 밖 노드를 밟았으면 그것만 더한다(선언 노드는 지우지 않는다).
    // 그래프 정의를 못 읽었을 때만 «밟은 길»로 세운다(지어내지 않는다).
    const declared = real
      ? mergeWalked(real, visible.steps)
      : graphQuery.isLoading && run.graphId
        ? null
        : graphFromSteps(run.graphId ?? run.runId, visible.steps);
    return declared ? applyRunGraphEvents(declared, visible.graphEvents) : null;
  }, [run, graphQuery.data, graphQuery.isLoading, visible]);
  // 묶음: 접은 묶음은 노드 하나로, 펼친 묶음은 이름 붙은 상자로. 기본 = 통합 보기(전부 펼침).
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const units = useMemo(() => graph ? groupNames(graph as GroupedRunGraph) : [], [graph]);
  const unitOf = useMemo(() => graph ? groupOf(graph as GroupedRunGraph) : new Map<string, string>(), [graph]);
  const foldApplied = useRef(false);
  useEffect(() => {
    if (!initialFolded || foldApplied.current || units.length === 0) return;
    foldApplied.current = true;
    setCollapsed(new Set(units));
  }, [initialFolded, units]);
  const view = useMemo(() => graph ? collapseGroups(graph as GroupedRunGraph, collapsed) : null, [graph, collapsed]);
  // 장면은 «그려진» 노드 위에서 돈다 — 접힌 묶음 안의 방문은 묶음 노드의 방문이다.
  const viewSteps: TraversalStep[] = useMemo(() => view ? steps.map((step) => ({ ...step, node: view.resolve(step.node) })) : steps, [view, steps]);
  const visibleViewSteps: TraversalStep[] = useMemo(() => view ? visible.steps.map((step) => ({ ...step, node: view.resolve(step.node) })) : visible.steps, [view, visible.steps]);
  const resourceBadgesByNode = useMemo(() => {
    const resources = stageNodeResourceBadges(
      visibleViewSteps, (node) => node, run?.substrate, view?.graph.nodes.map((node) => node.node_id),
    );
    return new Map([...resources].map(([node, badges]) => [node, badges.map((badge) => badge.replace(/미계측/g, '기록 없음'))] as const));
  }, [visibleViewSteps, run?.substrate, view]);
  const flow = useMemo(() => view ? runGraphToFlow(view.graph) : null, [view]);
  const sceneEdges: SceneEdge[] = useMemo(() => flow?.edges.map((edge) => ({
    id: edge.id, from: edge.source, to: edge.target, outcomes: (edge.data as unknown as TidyEdgeData).route.outcomes,
  })) ?? [], [flow]);

  // 카메라 따라가기 — 그래프가 넓으면 전체 맞춤은 글자가 작아진다. 재생·라이브 중엔 지금 노드로 다가가 따라간다.
  const [follow, setFollow] = useState(true);
  const flowRef = useRef<ReactFlowInstance | null>(null);
  const canvasRef = useRef<HTMLElement | null>(null);
  // onInit 뒤에 카메라 따라가기를 다시 걸기 위한 신호(첫 이동이 인스턴스 준비 전에 지나가지 않게).
  const [flowReady, setFlowReady] = useState(0);
  const started = useRef(false);
  const previousRunId = useRef(runId);
  useEffect(() => {
    if (stageMode && speed < 4) setSpeed(4);
  }, [stageMode, speed]);
  // 화면 폭 — 캔버스 높이·타임라인 높이·물러나기가 같은 문턱(700)을 본다(390px 실물 = 좁은 화면).
  const [viewportWidth, setViewportWidth] = useState(() => (typeof window === 'undefined' || !(window.innerWidth > 0) ? 1024 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const narrow = viewportWidth < NARROW_VIEWPORT;

  // Run-specific scene state resets without remounting its surrounding showcase panel.
  useEffect(() => {
    if (previousRunId.current === runId) return;
    previousRunId.current = runId;
    started.current = false;
    foldApplied.current = false;
    setCollapsed(new Set());
    setMode(null);
    setCursor(-1);
    setEntering(false);
    setPlaying(false);
    setSpeed(stageMode ? 4 : DEFAULT_SPEED);
    setFocus(null);
    setHovered(null);
    setFollow(true);
  }, [runId]);

  // 처음 열면: 라이브 런은 마지막 노드에, 끝난 런은 처음부터 자동 재생.
  useEffect(() => {
    if (!run || started.current || steps.length === 0) return;
    started.current = true;
    if (run.status === 'running') { setCursor(steps.length - 1); setEntering(steps.at(-1)!.outcome === null); }
    else { setCursor(0); setEntering(true); setPlaying(true); }
  }, [run, steps]);

  // 라이브 따라가기 — 새 노드가 원장에 들어오면 커서가 따라간다.
  useEffect(() => {
    if (effectiveMode !== 'live' || steps.length === 0) return;
    setCursor(steps.length - 1);
    setEntering(steps.at(-1)!.outcome === null);
  }, [effectiveMode, steps]);

  // 재생 — 노드가 «들어가며 빛나고» 절반 뒤 결과 색으로 가라앉고, 다음 노드로 토큰이 간다.
  useEffect(() => {
    if (effectiveMode !== 'replay' || !playing || steps.length === 0) return;
    const delay = replayDelayMs(steps, cursor, speed);
    const settle = window.setTimeout(() => setEntering(false), delay / 2);
    const advance = window.setTimeout(() => {
      if (cursor >= steps.length - 1) { setPlaying(false); return; }
      setCursor((value) => value + 1);
      setEntering(true);
    }, delay);
    return () => { window.clearTimeout(settle); window.clearTimeout(advance); };
  }, [effectiveMode, playing, cursor, speed, steps]);

  const visited = useMemo(() => new Set(viewSteps.map((step) => step.node)), [viewSteps]);
  const adaptiveLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const event of visible.graphEvents.slice(-8)) {
      if (event.type === 'node-added') labels.set(event.node, event.kind === 'hand' ? '손 노드' : '새 노드');
      else if (event.type === 'unit-expanded') labels.set(event.node, '깊이 상승');
      else if (event.type === 'edge-rerouted') { labels.set(event.from, '경로 수리'); labels.set(event.to, '경로 수리'); }
      else if (event.type === 'priority-changed') labels.set(event.node, `우선순위 ${event.from}→${event.to}`);
    }
    // A visited step absent from the declared snapshot is visible structural growth even
    // when its graph event was not captured in the traversal response.
    if (graphQuery.data) {
      const declared = new Set(graphQuery.data.nodes.map((node) => node.node_id));
      for (const step of steps) {
        if (!declared.has(step.node) && !labels.has(step.node)) labels.set(step.node, '새로 추가');
      }
    }
    return labels;
  }, [visible.graphEvents, graphQuery.data, steps]);
  const birthNodeIds = useMemo(() => {
    if (!stageMode) return new Set<string>();
    const previousStep = effectiveMode === 'live' ? viewSteps.at(-2) : cursor > 0 ? viewSteps[cursor - 1] : undefined;
    const currentStep = effectiveMode === 'live' ? viewSteps.at(-1) : viewSteps[cursor];
    const finalCursor = effectiveMode === 'live' || cursor >= steps.length - 1;
    return new Set(nodeBirthsBetweenSteps(visible.graphEvents, previousStep, currentStep, finalCursor));
  }, [stageMode, effectiveMode, viewSteps, cursor, steps.length, visible.graphEvents]);
  const scene = useMemo(() => sceneAt(flow?.nodes.map((node) => node.id) ?? [], sceneEdges, viewSteps, cursor, entering), [flow, sceneEdges, viewSteps, cursor, entering]);
  const toggleUnit = useCallback((group: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(group)) next.delete(group); else next.add(group);
    return next;
  }), []);
  const tokenMs = effectiveMode === 'replay' ? Math.max(250, replayDelayMs(steps, Math.max(0, cursor - 1), speed) * 0.6) : 1200;
  const hover = useMemo(() => hoverFocus(
    flow?.nodes.some((node) => node.id === hovered) ? hovered : null,
    flow?.edges.map((edge) => ({ id: edge.id, from: edge.source, to: edge.target })) ?? [],
  ), [hovered, flow]);
  const nodes = useMemo(() => {
    if (!flow) return [];
    const cards = flow.nodes.map((node) => ({
      ...node, type: 'live', zIndex: 1,
      ...(hover && !hover.nodes.has(node.id) ? { style: { ...node.style, opacity: WIRING_STYLE.dimNode } } : {}),
      data: {
        ...node.data, state: scene.nodeState[node.id] ?? 'pending', visits: scene.visits[node.id] ?? 0, focused: focus === node.id,
        stageMode, birthActive: birthNodeIds.has(node.id),
        ...(stageMode ? { resourceBadges: resourceBadgesByNode.get(node.id) } : {}),
        ...(adaptiveLabels.has(node.id) ? { adaptiveLabel: adaptiveLabels.get(node.id) } : {}),
        unrecorded: !live && !visited.has(node.id),
      } satisfies LiveNodeData,
    }));
    const boxes = groupBoxes(flow.nodes.map((node) => ({ id: node.id, position: node.position, width: RUN_NODE_WIDTH, height: node.data.height })), unitOf)
      .map((box) => ({
        id: box.id, type: 'groupBox', position: { x: box.x, y: box.y }, zIndex: 0, selectable: false, draggable: false, focusable: false,
        data: {
          group: box.group, memberCount: box.members.length, width: box.width, height: box.height, onCollapse: toggleUnit,
          state: aggregateGroupState(box.members.map((id) => scene.nodeState[id] ?? 'pending')),
          unrecorded: !live && box.members.every((id) => !visited.has(id)),
        } satisfies GroupBoxData,
      }));
    return [...boxes, ...cards];
  }, [flow, scene, focus, hover, live, visited, unitOf, toggleUnit, adaptiveLabels, stageMode, birthNodeIds]);
  const edges = useMemo(() => flow?.edges.map((edge) => ({
    ...edge, type: 'live',
    ...wiringEdgeStyle(hover, edge.id),
    className: hover?.edges.has(edge.id) ? 'wiring-edge-flow' : undefined,
    data: { ...(edge.data as unknown as TidyEdgeData), taken: scene.takenEdges.has(edge.id), active: scene.activeEdge === edge.id, tokenKey: `${edge.id}:${scene.cursor}`, tokenMs, mcpDirection: stageMode ? mcpEdgeDirection(edge.source, edge.target) : null, stageMode } satisfies LiveEdgeData,
  })) ?? [], [flow, scene, tokenMs, hover, stageMode]);

  const zoomTo = useCallback((nodeId: string | null) => {
    setFocus(nodeId);
    const instance = flowRef.current;
    if (!instance) return;
    if (nodeId) void instance.fitView({ nodes: [{ id: nodeId }], duration: 600, maxZoom: 1.4, padding: 0.6 });
    else void instance.fitView({ duration: 600, padding: 0.08, minZoom: 0.5 });
  }, []);

  const previousClearFocusVersion = useRef(clearFocusVersion);
  useEffect(() => {
    if (previousClearFocusVersion.current === clearFocusVersion) return;
    previousClearFocusVersion.current = clearFocusVersion;
    zoomTo(null);
  }, [clearFocusVersion, zoomTo]);

  const previousCameraRunId = useRef(runId);
  useEffect(() => {
    if (previousCameraRunId.current === runId) return;
    previousCameraRunId.current = runId;
    zoomTo(null);
  }, [runId, zoomTo]);

  const followNode = viewSteps[cursor]?.node ?? null;
  useEffect(() => {
    if (!follow || focus || !followNode || !flow) return;
    const node = flow.nodes.find((candidate) => candidate.id === followNode);
    const instance = flowRef.current;
    if (!node || !instance) return;
    // 폭에 맞춘 배율 — 1440 이면 1, 390 실물 폭(캔버스 ≈ 358px)이면 0.72: 카드와 양옆 간선이 잘리지 않고 들어온다.
    const width = canvasRef.current?.clientWidth ?? 1000;
    const zoom = followZoom(width);
    void instance.setCenter(node.position.x + RUN_NODE_WIDTH / 2, node.position.y + node.data.height / 2, { zoom, duration: 400 });
  }, [follow, focus, followNode, flow, flowReady]);

  // 재생이 끝나면 넓은 화면은 밟은 길 전체를 보여 준다. 폰은 읽을 수 있는 따라가기 배율을 유지한다.
  const finished = effectiveMode === 'replay' && !playing && steps.length > 0 && cursor === steps.length - 1;
  useEffect(() => {
    const minZoom = replayOverviewMinZoom(narrow);
    if (!finished || !follow || focus || minZoom === null) return;
    // 넓은 화면에서 밟은 노드를 맞춘다. 좁은 화면은 축소해 글자를 작게 만들지 않는다.
    const timer = window.setTimeout(() => void flowRef.current?.fitView({ nodes: [...visited].map((id) => ({ id })), duration: 800, padding: 0.08, minZoom }), 1200);
    return () => window.clearTimeout(timer);
  }, [finished, follow, focus, visited, narrow]);

  const seek = (index: number) => {
    setMode('replay'); setPlaying(false); setCursor(index); setEntering(false);
  };

  if (traversal.isLoading) return <p className="p-4 text-sm text-text-tertiary">실행 원장을 읽는 중…</p>;
  if (traversal.isError || !run) return <p role="alert" className="p-4 text-sm text-error">이 실행의 원장을 읽지 못했습니다 ({runId}).</p>;

  const focusVisits = focus ? steps.map((step, index) => ({ step, index })).filter(({ step }) => (view?.resolve(step.node) ?? step.node) === focus) : [];
  const current = cursor >= 0 ? steps[cursor] : undefined;
  const metrics = liveRunMetricCells(run, graph);
  const stageMetrics = liveRunStageMetrics(visible, graph);
  const recovery = failureRepairEvidence(visible);
  const unorderableEvents = unorderableGraphEventCount(run, cursor, effectiveMode === 'live');

  return (
    <div data-stage-mode={stageMode ? 'true' : 'false'} className={`flex min-h-0 flex-1 flex-col ${stageMode ? 'gap-2' : 'gap-3'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${live ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : run.status === 'completed' ? 'bg-success/15 text-success' : 'bg-error/15 text-error'}`}>
          {runStatusLabel(run.status)}
        </span>
        <h2 className={`order-first min-w-0 basis-full truncate font-semibold text-text-primary sm:order-none sm:basis-0 sm:flex-1 ${stageMode ? 'text-xl sm:text-2xl' : 'text-sm'}`} title={run.title ?? undefined}>{run.title ?? run.runId}</h2>
        {run.prNumber !== null && <span className="text-xs text-text-secondary">PR #{run.prNumber}</span>}
        <span className="font-mono text-[11px] text-text-tertiary">{run.runId.slice(0, 12)} · {run.graphId ?? '그래프 모름'}{run.substrate ? ` · ${run.substrate}` : ''}</span>
      </div>

      {stageMode && (
        <>
          <dl data-testid="stage-metrics" aria-label="무대 실측 숫자" className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {([
              ['노드', stageMetrics.nodes], ['간선', stageMetrics.edges], ['방문', stageMetrics.visits],
              ['실패', stageMetrics.failures], ['재배선', stageMetrics.repairs], ['MCP', stageMetrics.mcpEdges],
            ] as const).map(([label, value]) => (
              <div key={label} className="stage-counter rounded-xl border border-white/15 bg-slate-950/90 px-3 py-2 text-center shadow-lg">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.2em] text-cyan-200/75">{label}</dt>
                <dd className="font-mono text-2xl font-black leading-tight text-white sm:text-4xl">{value ?? '—'}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap items-center gap-2 text-xs">
              <span data-testid="stage-recovery" className={`rounded-full px-3 py-1 font-bold ${recovery ? 'bg-emerald-400/20 text-emerald-200' : 'bg-amber-400/15 text-amber-200'}`}>
              {recovery ? `실패 → 수리 · ${recovery.repair.was} ↝ ${recovery.repair.to}` : stageMetrics.failures ? '실패 기록 · 수리 경로는 미기록' : '이 런에 실패→수리 사건 없음'}
            </span>
            {unorderableEvents > 0 && <span data-testid="stage-order-uncertainty" role="status" className="rounded-full border border-amber-300/40 px-2 py-1 text-amber-100">사건 순서 미확인 {unorderableEvents}</span>}
            <span className="rounded-full border border-cyan-300/40 px-2 py-1 text-cyan-100">실행 기반 {run.substrate ?? '미계측'} · 노드별 host/model은 배지 확인</span>
            {stageMetrics.births > 0 && <span className="rounded-full border border-fuchsia-300/40 px-2 py-1 text-fuchsia-100">노드 탄생 {stageMetrics.births}</span>}
            <span className="ml-auto flex items-center gap-3 text-[11px] text-white/75">
              <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-cyan-300" />aside → 엘라누스 MCP</span>
              <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-pink-400" />엘라누스 → aside</span>
            </span>
          </div>
        </>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div role="group" aria-label="보기" className="flex overflow-hidden rounded border border-border">
          <button type="button" disabled={!live} onClick={() => { setMode('live'); setPlaying(false); }}
            className={`px-2 py-1 ${effectiveMode === 'live' ? 'bg-primary text-primary-foreground' : ''} disabled:opacity-40`}>● 라이브</button>
          <button type="button" onClick={() => { setMode('replay'); }}
            className={`px-2 py-1 ${effectiveMode === 'replay' ? 'bg-primary text-primary-foreground' : ''}`}>리플레이</button>
        </div>
        {effectiveMode === 'replay' && (
          <>
            <button type="button" aria-label={playing ? '일시정지' : '재생'} onClick={() => {
              if (!playing && cursor >= steps.length - 1) { setCursor(0); setEntering(true); }
              setPlaying(!playing);
            }} className="rounded border border-border px-2.5 py-1 font-semibold">{playing ? '⏸ 일시정지' : '▶ 재생'}</button>
            <button type="button" onClick={() => { setCursor(0); setEntering(true); setPlaying(false); }} className="rounded border border-border px-2 py-1">처음</button>
            <div role="group" aria-label="속도" className="flex overflow-hidden rounded border border-border">
              {SPEEDS.filter((value) => !stageMode || value >= 4).map((value) => (
                <button key={value} type="button" onClick={() => setSpeed(value)} aria-pressed={speed === value}
                  className={`px-2 py-1 ${speed === value ? 'bg-accent/20 font-semibold text-text-primary' : 'text-text-secondary'}`}>{value}×</button>
              ))}
            </div>
            <input type="range" aria-label="재생 위치" min={0} max={Math.max(0, steps.length - 1)} value={Math.max(0, cursor)}
              onChange={(event) => seek(Number(event.target.value))} className="min-w-[120px] flex-1" />
          </>
        )}
        <span className="text-text-tertiary">{Math.max(0, cursor + 1)}/{steps.length} 단계{current ? ` · ${current.node} ×${current.visit}` : ''}</span>
        <button type="button" onClick={() => { setFollow(false); onNodeSelect?.(null); zoomTo(null); }} className="rounded border border-border px-2 py-1">전체 보기</button>
        <button type="button" aria-pressed={follow} onClick={() => { setFollow(!follow); onNodeSelect?.(null); setFocus(null); }}
          className={`rounded border px-2 py-1 ${follow ? 'border-primary text-primary' : 'border-border'}`}>카메라 따라가기</button>
        {units.length > 0 && (
          <button type="button" data-testid="toggle-units" onClick={() => { onNodeSelect?.(null); setFocus(null); setCollapsed(collapsed.size === units.length ? new Set() : new Set(units)); }}
            className="rounded border border-border px-2 py-1">{collapsed.size === units.length ? '묶음 펼치기 (통합 보기)' : '묶음 접기'}</button>
        )}
      </div>

      {!stageMode && <dl data-testid="live-run-metrics" aria-label="실행 지표" className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        <div data-testid="metric-nodes" className="rounded border border-border bg-surface px-2 py-1">
          <dt className="text-text-tertiary">노드 수</dt>
          <dd className="font-mono font-semibold text-text-primary">{metrics.nodeCount}</dd>
        </div>
        <div data-testid="metric-edges" className="rounded border border-border bg-surface px-2 py-1">
          <dt className="text-text-tertiary">간선 수</dt>
          <dd className="font-mono font-semibold text-text-primary">{metrics.edgeCount}</dd>
        </div>
        <div data-testid="metric-elapsed" className="rounded border border-border bg-surface px-2 py-1">
          <dt className="text-text-tertiary">경과 시간</dt>
          <dd className="font-mono font-semibold text-text-primary">{metrics.elapsed}</dd>
        </div>
        <div data-testid="metric-cost" className="rounded border border-border bg-surface px-2 py-1">
          <dt className="text-text-tertiary">비용</dt>
          <dd className="font-mono font-semibold text-text-primary">{metrics.cost}</dd>
        </div>
      </dl>}

      <div className={`flex min-h-0 flex-1 flex-col gap-3 ${stageMode ? 'stage-workspace' : 'lg:flex-row'}`}>
        {/* 좁은 화면(세로 쌓임)에서는 그래프가 이 화면의 본체 — 타임라인을 300px 로 낮춘 만큼 캔버스를 더 준다. */}
        <section ref={canvasRef} aria-label="실행 그래프" data-viewport={narrow ? 'narrow' : 'wide'}
          className={`relative min-w-0 overflow-hidden rounded-lg border border-border bg-surface ${stageMode ? 'stage-canvas' : `${narrow ? 'h-[65dvh] min-h-[380px]' : 'h-[60dvh] min-h-[340px]'} lg:h-[calc(100dvh-230px)] lg:min-h-[520px] lg:flex-1`}`}>
          {steps.length === 0 && <p className="absolute left-3 top-3 z-10 text-xs text-text-tertiary">아직 노드에 들어가지 않았습니다(원장에 `pipeline-node-entry` 없음).</p>}
          {flow && (
            <ReactFlow key={`${graph?.id ?? 'graph'}:${[...collapsed].sort().join(',')}`} nodes={nodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
              onInit={(instance) => { flowRef.current = instance as unknown as ReactFlowInstance; setFlowReady((value) => value + 1); }}
              onNodeMouseEnter={(_event, node) => { if (node.type !== 'groupBox') setHovered(node.id); }}
              onNodeMouseLeave={() => setHovered(null)}
              onNodeClick={(_event, node) => {
                if (node.type === 'groupBox') return;
                if (isGroupNodeId(node.id)) {
                  // 접힌 묶음을 누르면 그 묶음을 펼치고 그 안으로 들어간다.
                  const group = (node.data as { group?: string }).group ?? node.id.slice('group:'.length);
                  toggleUnit(group);
                  onNodeSelect?.(null);
                  setFocus(null);
                  window.setTimeout(() => void flowRef.current?.fitView({ nodes: [{ id: `box:${group}` }], duration: 600, maxZoom: 1.4, padding: 0.2 }), 80);
                  return;
                }
                onNodeSelect?.(focus === node.id ? null : node.id);
                zoomTo(focus === node.id ? null : node.id);
              }}
              onPaneClick={() => { if (focus) { onNodeSelect?.(null); zoomTo(null); } }}
              fitView fitViewOptions={{ padding: 0.08, minZoom: 0.5 }} minZoom={0.2} maxZoom={2}
              nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} edgesFocusable={false} deleteKeyCode={null}
              proOptions={{ hideAttribution: true }} className="!bg-surface">
              <Background />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
          {focus && (
            <div data-testid="node-detail" className="absolute bottom-3 left-3 right-3 z-10 max-h-[45%] overflow-y-auto rounded-lg border border-border bg-background/95 p-3 text-xs shadow-lg backdrop-blur sm:right-auto sm:w-[320px]">
              <div className="mb-1 flex items-center gap-2">
                <span className="font-mono text-sm font-semibold text-text-primary">{focus}</span>
                <span className="text-text-tertiary">방문 {focusVisits.length}회</span>
                <button type="button" onClick={() => zoomTo(null)} className="ml-auto rounded border border-border px-1.5">닫기</button>
              </div>
              {focusVisits.length === 0 && <p className="text-text-tertiary">{live ? '아직 이 노드에 들어가지 않았습니다.' : '기록 없음 — 이 실행의 원장에 이 노드의 사건이 없습니다.'}</p>}
              <ul className="space-y-1">
                {focusVisits.map(({ step, index }) => (
                  <li key={index}>
                    <button type="button" onClick={() => seek(index)} className="w-full rounded px-1 py-0.5 text-left hover:bg-surface-elevated">
                      <span className="font-mono text-text-secondary">시각 {kstClock(step.at)}</span>{' '}
                      <span className="font-semibold">×{step.visit}</span>{' '}
                      <span className={step.outcome === 'fail' ? 'text-error' : step.outcome === null ? 'text-amber-500' : 'text-success'}>{step.outcome ?? '도는 중'}</span>{' '}
                      <span className="text-text-tertiary">소요 {durationLabel(step.durationMs)}</span>
                      {stageMode && <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-cyan-700 dark:text-cyan-200" data-testid={`visit-resources-${step.node}-${step.visit}`}>
                        <span>호스트 {recordedResource(step.resources?.host)}</span>
                        <span>Pod {recordedResource(step.resources?.pod)}</span>
                        <span>모델 {recordedResource(step.resources?.models)}</span>
                        <span>도구·플러그인 {recordedResource(step.resources?.plugins)}</span>
                      </span>}
                      {step.detail && <span className="block text-text-secondary">{step.detail}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <aside aria-label={stageMode ? '노드별 자원 패널' : '실행 타임라인'} className={`overflow-y-auto rounded-lg border border-border bg-surface ${stageMode ? 'stage-timeline' : `${narrow ? 'max-h-[300px]' : 'max-h-[420px]'} lg:max-h-[calc(100dvh-230px)] lg:w-[340px] lg:shrink-0`}`}>
          <h3 className="sticky top-0 border-b border-border bg-surface px-3 py-2 text-xs font-semibold">{stageMode ? '자원 지도 · 방문별 원장 기록' : '타임라인 (KST)'}</h3>
          <ol>
            {steps.map((step, index) => {
              const future = index > cursor;
              const now = index === cursor;
              return (
                <li key={index}>
                  <button type="button" onClick={() => { seek(index); zoomTo(view?.resolve(step.node) ?? step.node); }} data-testid={`timeline-step-${index}`}
                    className={`grid w-full grid-cols-[64px_1fr_auto] items-baseline gap-x-2 border-b border-border/60 px-3 py-1.5 text-left text-xs transition-opacity ${future ? 'opacity-35' : ''} ${now ? 'bg-accent/10' : 'hover:bg-surface-elevated'}`}>
                    <span className="font-mono text-text-tertiary">{kstClock(step.at)}</span>
                    <span className="font-mono font-semibold text-text-primary">{step.node}{step.visit > 1 ? ` ×${step.visit}` : ''}</span>
                    <span className={step.outcome === 'fail' ? 'text-error' : step.outcome === null ? 'text-amber-500' : 'text-success'}>
                      {step.outcome === null ? '도는 중' : step.outcome === 'fail' ? '실패' : '통과'}
                    </span>
                    <span className="text-[11px] text-text-tertiary">{durationLabel(step.durationMs)}</span>
                    <span className="col-span-2 truncate text-[11px] text-text-secondary" title={step.detail ?? undefined}>{step.detail ?? ''}</span>
                    {stageMode && <span data-testid={`resource-visit-${step.node}-${step.visit}`} className="col-span-3 grid grid-cols-2 gap-x-2 text-[11px] text-cyan-700 dark:text-cyan-200">
                      <span>호스트 {recordedResource(step.resources?.host)}</span>
                      <span>Pod {recordedResource(step.resources?.pod)}</span>
                      <span>모델 {recordedResource(step.resources?.models)}</span>
                      <span>도구·플러그인 {recordedResource(step.resources?.plugins)}</span>
                    </span>}
                  </button>
                </li>
              );
            })}
          </ol>
        </aside>
      </div>
      <p className="shrink-0 text-[11px] text-text-tertiary">배선도 디자인: <a href="https://malfoy-meme-making.vercel.app/wiring/index.html" target="_blank" rel="noopener noreferrer" className="underline">공냥이 AI 실험실</a></p>
    </div>
  );
}

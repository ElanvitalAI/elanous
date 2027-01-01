'use client';

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Background, Controls, Handle, Position, ReactFlow, type NodeProps, type NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useNexusClient } from '@/nexus/hooks/use-nexus-context';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import { useGraphHistory } from './use-graph-history';
import { NexusApiError, type GraphKindEntry, type HarnessGraphEventWire, type RunGraphDetail } from '@/nexus/client';
import { applyRunGraphEvents, RUN_NODE_WIDTH, runGraphToFlow, type RunGraphNodeData } from '@/lib/run-graph-flow';
import { ElanStage } from '@/components/chat/ElanStage';
import { overlayLedgerFromFeed, runRecordNotice } from './run-feed';
import type { StagePolicy } from '../../../../../src/work-canvas/elan-stage';
import {
  nodeBadgeText, organBadgeText, organStageTarget, pickRunGraph, replayStops, runOverlay, stoppedReason,
  type NodeBadge, type RunOverlayLedger,
} from './run-overlay';
import { TIDY_EDGE_TYPES } from './TidyEdge';
import { RunGraphShowcase } from './RunGraphShowcase';
import { QualityBoard } from './QualityBoard';
import {
  CORE_GRAPH_KINDS,
  addRunGraphEdge,
  addRunGraphNode,
  readRunGraphYaml,
  removeRunGraphEdge,
  removeRunGraphNode,
  runGraphFailRouteBlocked,
  runGraphFailTarget,
  setRunGraphFailTarget,
  setRunGraphNodeKind,
  setRunGraphNodeRecipe,
  writeRunGraphYaml,
} from '@/lib/run-graph-yaml-edit';

const KIND_COLORS: Record<string, string> = {
  agent: '#3b82f6', gate: '#f59e0b', git: '#10b981', judge: '#a855f7',
  observe: '#06b6d4', hitl: '#f43f5e', subgraph: '#8b5cf6',
};

/** CANVAS-RUN-OVERLAY — appended-in-run nodes: purple dashed box (WEAVE-DYNAMIC-ELAN §2b). */
const APPENDED_COLOR = '#a855f7';

type RunNodeView = RunGraphNodeData & { run?: NodeBadge; onOpenStage?: () => void };

function RunNode({ data }: NodeProps) {
  const node = data as RunNodeView;
  const run = node.run;
  const appended = run?.appended ?? null;
  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2 shadow-sm" data-run-state={run?.state}
      data-testid={`run-node-${node.label}`}
      style={{ width: RUN_NODE_WIDTH, borderLeft: `4px solid ${KIND_COLORS[node.kind] ?? '#64748b'}`, minHeight: node.height,
        ...(appended ? { border: `2px dashed ${APPENDED_COLOR}` } : {}) }}>
      {node.inputHandles.map((id, index) => (
        <Handle key={id} id={id} type="target" position={Position.Left} className="!pointer-events-none !opacity-0"
          style={{ top: `${((index + 1) / (node.inputHandles.length + 1)) * 100}%` }} />
      ))}
      <div className="flex items-center gap-1 text-[11px] text-text-tertiary">
        <span>{node.kind}</span>
        {node.entry && <span className="rounded bg-success/15 px-1 text-success">entry</span>}
        {node.terminal && <span className="rounded bg-accent/15 px-1 text-accent">terminal</span>}
      </div>
      <div className="font-mono text-xs font-semibold text-text-primary">{node.label}</div>
      <div className="max-w-[170px] truncate text-[11px] text-text-tertiary" title={node.recipe}>
        {node.recipe} · max {node.maxVisits}
      </div>
      {node.outcomes.length > 0 && (
        <div className="max-w-[170px] truncate text-[11px] text-text-tertiary" title={node.outcomes.join(' · ')}>
          {node.outcomes.join(' · ')}
        </div>
      )}
      {run && <div className="max-w-[170px] whitespace-normal break-words text-[11px] font-semibold text-text-primary" data-testid={`run-badge-${node.label}`}>{nodeBadgeText(run)}</div>}
      {run && stoppedReason(run) && <div className="max-w-[170px] break-words text-[11px] text-text-secondary" data-testid={`run-stop-reason-${node.label}`}>
        {stoppedReason(run)}
      </div>}
      {run?.road && <div className="max-w-[170px] break-words text-[11px] text-text-secondary" data-testid={`run-road-${node.label}`}>
        {run.road.road === 'api' ? 'API' : run.road.road === 'browser' ? 'Browser' : 'Screen'} · {run.road.reason}
      </div>}
      {appended && (
        <div className="max-w-[170px] truncate text-[11px]" style={{ color: APPENDED_COLOR }} title={`${appended.who} · ${appended.why}`}
          data-testid={`run-append-${node.label}`}>
          {appended.badge} 런 중 생김 · {appended.who} · {appended.why}
        </div>
      )}
      {run?.organ && (
        <div className="flex max-w-[170px] items-center gap-1 text-[11px] text-text-secondary" data-testid={`run-organ-${node.label}`}>
          <span className="truncate">{organBadgeText(run.organ)}</span>
          {node.onOpenStage && <button type="button" className="nodrag rounded border border-border px-1" onClick={(event) => { event.stopPropagation(); node.onOpenStage?.(); }}>Open Elan stage</button>}
        </div>
      )}
      {node.outputHandles.map((id, index) => (
        <Handle key={id} id={id} type="source" position={Position.Right} className="!pointer-events-none !opacity-0"
          style={{ top: `${((index + 1) / (node.outputHandles.length + 1)) * 100}%` }} />
      ))}
    </div>
  );
}

const NODE_TYPES: NodeTypes = { run: RunNode };
const EDGE_OPTIONS = { labelStyle: { fill: 'var(--text-primary, #334155)', fontSize: 12 }, labelBgStyle: { fill: 'var(--surface, #fff)' } };

function errorText(error: unknown): string {
  if (error instanceof NexusApiError) {
    const body = error.body as { errors?: Array<{ message?: string }>; reason?: string } | null;
    const parser = body?.errors?.map((issue) => issue.message).filter(Boolean).join(' · ');
    return parser || body?.reason || `저장 검증 실패 (${error.status})`;
  }
  return error instanceof Error ? error.message : '저장에 실패했습니다.';
}

/** Core graphs offer clone-to-edit. Mine graphs edit the document tree and save through PUT. */
export function RunGraphView({ palette: sharedPalette, initialGraphId, onNewGraph, onOpenInCanvas, runs, graphVersions, onOpenStage }: {
  palette?: GraphKindEntry[];
  initialGraphId?: string;
  /** CGE-EDIT — start an empty graph on the editing canvas. */
  onNewGraph?: () => void;
  /** CGE-EDIT — open this «mine» graph's working copy on the editing canvas. */
  onOpenInCanvas?: (id: string, yaml: string) => void;
  /** CANVAS-RUN-OVERLAY — this graph's runs from the run ledger (newest first). Badges are their projection only. */
  runs?: readonly RunOverlayLedger[];
  /** Graph versions by hash — a past run is drawn on the version it was pinned to. */
  graphVersions?: Readonly<Record<string, RunGraphDetail>>;
  /** An organ node opens the Elan stage of its organ (zoom 2). */
  onOpenStage?: (target: { node: string; organ: string; gen: number }) => void;
} = {}) {
  const client = useNexusClient();
  const queries = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [yaml, setYaml] = useState<string | null>(null);
  useUnsavedEdit(yaml !== null);
  const [nodeId, setNodeId] = useState('note');
  const [kind, setKind] = useState<string>(CORE_GRAPH_KINDS[0]);
  const [recipe, setRecipe] = useState('read-only');
  const [edgeFrom, setEdgeFrom] = useState('');
  const [edgeOutcome, setEdgeOutcome] = useState('pass');
  const [edgeTo, setEdgeTo] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [ignoredKeys, setIgnoredKeys] = useState<string[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);
  // DEMO-GRAPH-LIVE-SHOWCASE — 명시적 쇼케이스 진입/복귀. 진입해도 편집 상태(YAML 초안·undo 스택·선택 노드)는 컴포넌트 트리 안에 그대로 남는다.
  const [showcase, setShowcase] = useState(false);
  const history = useGraphHistory();
  const list = useQuery({ queryKey: ['run-graphs'], queryFn: () => client.getRunGraphs() });
  const kinds = useQuery({
    queryKey: ['graph-kinds', 'harness'],
    queryFn: () => client.getGraphKinds('harness'),
    enabled: !sharedPalette,
    retry: false,
  });
  const palette = sharedPalette ?? (kinds.data?.kinds.length ? kinds.data.kinds : null) ?? CORE_GRAPH_KINDS.map((entry) => ({
    graph: 'harness' as const, kind: entry, plugin: null, description: '', schema: {}, core: true,
  }));
  const selectedKind = palette.some((entry) => entry.kind === kind) ? kind : (palette[0]?.kind ?? kind);
  const selected = selectedId ?? list.data?.graphs.find((graph) => graph.id === initialGraphId)?.id ?? list.data?.graphs[0]?.id ?? null;
  const summary = list.data?.graphs.find((graph) => graph.id === selected);
  const previewOpen = selected !== null && selected === previewId && summary?.source === 'core';
  const detail = useQuery({
    queryKey: ['run-graph', selected],
    queryFn: () => client.getRunGraph(selected!),
    enabled: selected !== null,
  });
  const editable = summary?.editable === true && summary.source === 'mine' && detail.data?.id === selected && detail.data.source === 'mine' && detail.data.editable === true;
  const flat = useQuery({
    queryKey: ['run-graph-flat', editable ? null : selected],
    queryFn: () => client.getRunGraphFlat!(selected!),
    enabled: !editable && selected !== null && typeof client.getRunGraphFlat === 'function',
  });
  const flatSupported = typeof client.getRunGraphFlat === 'function';
  const raw = useQuery({
    queryKey: ['run-graph-yaml', editable || previewOpen ? selected : null],
    queryFn: () => client.getRunGraphYaml(selected!),
    enabled: (editable && selected !== null) || previewOpen,
  });
  const currentYaml = !editable ? null : draftId === selected ? yaml : raw.data?.id === selected && raw.data.source === 'mine' && raw.data.editable ? raw.data.yaml : null;
  const displayGraph = editable ? detail.data : flatSupported && flat.data?.id === selected ? flat.data : undefined;
  // CANVAS-RUN-OVERLAY — the chosen run (default newest) at the replay cut; drawn on the version it ran on.
  const [runIndex, setRunIndex] = useState(0);
  const [cut, setCut] = useState<number | null>(null);
  const [stageNode, setStageNode] = useState<string | null>(null);
  const [diagnostic, setDiagnostic] = useState<{ graph: string; run: string; node: string; seq: number } | null>(null);
  // Any change of the shown graph (list click · clone · first load) starts again at its newest run, whole ledger.
  const [runScope, setRunScope] = useState<string | null>(selected);
  if (runScope !== selected) { setRunScope(selected); setRunIndex(0); setCut(null); setStageNode(null); }
  // Without a `runs` prop the canvas reads the daemon's run feed (operator gate · read-only): the run list, then the chosen
  // run's ledger ⊕ its organ nodes' organ-event@1 lines folded by the stage reducer.
  const feedOn = !runs && selected !== null && typeof client.getGraphRunFeed === 'function' && typeof client.getGraphRunFeedRun === 'function';
  const feedList = useQuery({ queryKey: ['run-feed', selected], queryFn: () => client.getGraphRunFeed!(selected!), enabled: feedOn, retry: false });
  const feedRunId = feedList.data?.runs[runIndex]?.runId ?? feedList.data?.runs[0]?.runId ?? null;
  const feedLedger = useQuery({
    queryKey: ['run-feed', selected, feedRunId],
    enabled: feedOn && feedRunId !== null,
    retry: false,
    refetchInterval: query => query.state.data?.status === 'running' ? query.state.data.policy?.feed.retryMs ?? false : false,
    queryFn: async () => {
      const { ledger: wire } = await client.getGraphRunFeedRun!(selected!, feedRunId!);
      const refs = Object.entries(wire.organRefs);
      let policy: StagePolicy | null = null;
      const lines: Record<string, Record<string, unknown>[]> = {};
      if ((refs.length || Object.keys(wire.stageLines ?? {}).length) && client.getStagePolicy) {
        try { policy = (await client.getStagePolicy()).policy as StagePolicy; } catch { policy = null; }
        for (const [node, ref] of refs) {
          try { if (client.getOrganEvents) lines[node] = (await client.getOrganEvents(ref.organ)).events; } catch { /* no badge for that organ */ }
        }
      }
      return { ...overlayLedgerFromFeed(wire, lines, policy), policy, recordNotice: runRecordNotice(wire) };
    },
  });
  const runChoices: ReadonlyArray<{ runId: string; startedAt?: string | null }> | null = runs ?? feedList.data?.runs ?? null;
  const ledger = runs ? (runs[runIndex] ?? runs[0] ?? null) : (feedLedger.data ?? null);
  const currentVersion = displayGraph?.graph_hash ?? null;
  const overlay = useMemo(() => ledger ? runOverlay(ledger, { currentVersion, ...(cut !== null ? { uptoSeq: cut } : {}) }) : null, [ledger, currentVersion, cut]);
  const stops = useMemo(() => ledger ? replayStops(ledger) : [], [ledger]);
  // A run whose version is not at hand is not projected onto another version's graph — the banner says so, no badges.
  const runPick = useMemo(() => displayGraph && ledger ? pickRunGraph(ledger, graphVersions ?? {}, displayGraph, currentVersion) : null,
    [displayGraph, ledger, graphVersions, currentVersion]);
  const versionMissing = runPick !== null && runPick.newerDraft && !runPick.pinned;
  const diagnosticBadge = diagnostic && diagnostic.graph === selected && diagnostic.run === ledger?.runId && !versionMissing
    ? overlay?.nodes[diagnostic.node] : undefined;
  const shownDiagnostic = diagnosticBadge?.state === 'failed' && diagnosticBadge.seq === diagnostic?.seq ? diagnosticBadge : undefined;
  const runGraph = useMemo(() => {
    if (!displayGraph || !ledger || !overlay || !runPick || versionMissing) return displayGraph;
    const base = runPick.graph;
    const growth = ledger.steps.filter((step) => step.seq <= overlay.upto && (step.type === 'node-added' || step.type === 'edge-rerouted'));
    return applyRunGraphEvents({ ...base, id: displayGraph.id }, growth as unknown as HarnessGraphEventWire[]);
  }, [displayGraph, ledger, overlay, runPick, versionMissing]);
  const flow = useMemo(() => runGraph && runGraph.id === selected ? runGraphToFlow(runGraph) : null, [runGraph, selected]);
  const stagePolicy = feedLedger.data?.policy;
  const stage = stageNode !== null && overlay && ledger && !versionMissing
    ? (overlay.upto >= overlay.lastSeq ? ledger.organs?.[stageNode] : ledger.organAt?.(stageNode, overlay.upto))
    : null;
  const nodes = useMemo(() => flow?.nodes.map((node) => {
    const badge = versionMissing ? undefined : overlay?.nodes[node.id];
    const target = overlay && (onOpenStage || stagePolicy) && !versionMissing ? organStageTarget(overlay, node.id) : null;
    return { ...node, type: 'run', data: { ...node.data, ...(badge ? { run: badge } : {}), ...(target ? { onOpenStage: () => { if (onOpenStage) onOpenStage(target); else setStageNode(node.id); } } : {}) } };
  }) ?? [], [flow, overlay, onOpenStage, stagePolicy, versionMissing]);
  const edges = useMemo(() => flow?.edges.map((edge) => {
    if (versionMissing) return edge;
    const taken = overlay?.edges.find((e) => e.from === edge.source && e.to === edge.target);
    const moved = overlay?.rerouted.some((e) => e.from === edge.source && e.to === edge.target);
    if (!taken && !moved) return edge;
    return { ...edge, data: { ...edge.data, ...(taken ? { runExit: taken.exit } : {}) },
      style: moved ? { stroke: APPENDED_COLOR, strokeDasharray: '4 3' } : { strokeWidth: 3 } };
  }) ?? [], [flow, overlay, versionMissing]);
  const draftGraph = useMemo(() => currentYaml === null ? null : readRunGraphYaml(currentYaml), [currentYaml]);
  const formNodeId = draftGraph?.toJS()?.nodes?.some((node: { node_id?: string }) => node.node_id === nodeId) ? nodeId : null;
  const failTarget = formNodeId && draftGraph ? runGraphFailTarget(draftGraph, formNodeId) ?? '' : '';
  const failBlocked = formNodeId && draftGraph ? runGraphFailRouteBlocked(draftGraph, formNodeId) : null;
  const targetIds: string[] = draftGraph?.toJS()?.nodes?.map((node: { node_id?: string }) => node.node_id).filter((id: unknown): id is string => typeof id === 'string' && id !== formNodeId) ?? [];

  function edit(next: (text: string) => string) {
    if (!editable || !selected || currentYaml === null || save.isPending) return;
    try {
      const updated = next(currentYaml);
      if (updated === currentYaml) return;
      history.record(currentYaml);
      setDraftId(selected);
      setYaml(updated);
      setSaveError(null);
      setIgnoredKeys([]);
      setValidationError(null);
    } catch (error) {
      setSaveError(errorText(error));
    }
  }

  function restore(direction: 'undo' | 'redo') {
    if (!editable || !selected || currentYaml === null || save.isPending) return;
    const restored = history[direction](currentYaml);
    if (restored === null) return;
    setDraftId(selected);
    setYaml(restored);
    setSaveError(null);
    setIgnoredKeys([]);
    setValidationError(null);
  }

  const clone = useMutation({
    mutationFn: () => client.cloneRunGraph(selected!, `${selected}-mine`),
    onSuccess: async (created) => {
      history.reset();
      setDraftId(null);
      setYaml(null);
      setSaveError(null);
      setValidationError(null);
      setIgnoredKeys([]);
      await queries.invalidateQueries({ queryKey: ['run-graphs'] });
      setSelectedId(created.id);
    },
  });
  const save = useMutation({
    mutationFn: async ({ savingId, savingYaml }: { savingId: string; savingYaml: string }) => {
      const validation = await client.validateGraph('harness', savingYaml);
      setIgnoredKeys(validation.ignoredKeys);
      if (!validation.ok || validation.errors.length > 0) {
        setValidationError(validation.errors.map((issue) => issue.message).join(' · ') || '그래프 검증에 실패했습니다.');
        return;
      }
      setValidationError(null);
      return client.putRunGraphYaml(savingId, savingYaml);
    },
    onSuccess: async (saved) => {
      if (!saved) return;
      setSaveError(null);
      history.reset();
      setDraftId(null);
      setYaml(null);
      await queries.invalidateQueries({ queryKey: ['run-graph', saved.id] });
      await queries.invalidateQueries({ queryKey: ['run-graph-yaml', saved.id] });
    },
    onError: (error) => setSaveError(errorText(error)),
  });

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside className="w-56 shrink-0 overflow-y-auto border-r border-border" aria-label="실행 그래프 목록">
        <div className="flex items-center justify-between gap-2 px-3 py-3">
          <h2 className="text-xs font-semibold">실행 그래프</h2>
          {onNewGraph && <button type="button" onClick={onNewGraph} className="rounded bg-primary px-2 py-1 text-xs text-primary-foreground">새 그래프</button>}
        </div>
        {list.isLoading && <p className="px-3 text-xs text-text-tertiary">불러오는 중…</p>}
        {list.isError && <p role="alert" className="px-3 text-xs text-error">그래프 목록을 불러오지 못했습니다.</p>}
        {list.data?.graphs.length === 0 && <p className="px-3 text-xs text-text-tertiary">그래프가 없습니다.</p>}
        <ul>{list.data?.graphs.map((graph) => (
          <li key={graph.id}>
            <button type="button" onClick={() => {
              if (graph.id !== selected) {
                history.reset();
                setPreviewId(null);
                setDraftId(null);
                setYaml(null);
              }
              setSelectedId(graph.id);
              setSaveError(null);
              setValidationError(null);
              setIgnoredKeys([]);
            }}
              disabled={save.isPending || clone.isPending}
              aria-current={selected === graph.id ? 'true' : undefined}
              className={`w-full px-3 py-2 text-left text-xs hover:bg-surface-elevated ${selected === graph.id ? 'bg-accent/15 text-text-primary' : 'text-text-secondary'}`}>
              <span className="block font-mono">{graph.id}</span>
              <span className="text-[11px] text-text-tertiary">
                {graph.nodeCount} nodes · {graph.source === 'mine' ? '내 그래프' : 'core'} · {graph.editable ? '편집' : '읽기 전용'}
              </span>
            </button>
          </li>
        ))}</ul>
      </aside>
      <section className="relative flex min-w-0 flex-1 flex-col bg-surface" aria-label="실행 그래프 캔버스">
        {showcase ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <RunGraphShowcase onExit={() => setShowcase(false)} />
          </div>
        ) : (
        <>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
          <button type="button" data-testid="showcase-toggle" onClick={() => setShowcase(true)}
            className="rounded border border-border px-2 py-1 text-xs">쇼케이스</button>
          {summary?.source === 'core' && (
            <button type="button" aria-label="Preview template YAML" aria-expanded={previewOpen}
              onClick={() => setPreviewId(previewOpen ? null : selected)}
              className="rounded border border-border px-2 py-1 text-xs">{previewOpen ? 'Hide YAML' : 'Preview YAML'}</button>
          )}
          {summary && !summary.editable && (
            <button type="button" onClick={() => clone.mutate()} disabled={clone.isPending}
              className="rounded border border-border px-2 py-1 text-xs">Edit a copy</button>
          )}
          {editable && onOpenInCanvas && selected && currentYaml !== null && (
            <button type="button" onClick={() => onOpenInCanvas(selected, currentYaml)}
              className="rounded border border-primary px-2 py-1 text-xs text-primary">캔버스에서 편집</button>
          )}
          {editable && (
            <>
              <button type="button" onClick={() => restore('undo')} disabled={!history.canUndo || currentYaml === null || save.isPending}
                className="rounded border border-border px-2 py-1 text-xs">되돌리기</button>
              <button type="button" onClick={() => restore('redo')} disabled={!history.canRedo || currentYaml === null || save.isPending}
                className="rounded border border-border px-2 py-1 text-xs">다시 실행</button>
              <label className="text-[11px] text-text-tertiary">kind
                <select aria-label="노드 kind" value={selectedKind} onChange={(event) => setKind(event.target.value)} className="ml-1 text-xs">
                  {palette.map((entry) => <option key={`${entry.plugin ?? 'core'}:${entry.kind}`} value={entry.kind}>{entry.kind}{entry.plugin ? ` · ${entry.plugin}` : ''}</option>)}
                </select>
              </label>
              <input aria-label="노드 id" value={nodeId} onChange={(event) => setNodeId(event.target.value)} className="w-24 rounded border border-border px-1 text-xs" />
              <input aria-label="recipe" value={recipe} onChange={(event) => setRecipe(event.target.value)} className="w-28 rounded border border-border px-1 text-xs" />
              <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => edit((text) => {
                const doc = readRunGraphYaml(text);
                addRunGraphNode(doc, { nodeId, kind: selectedKind, recipe });
                return writeRunGraphYaml(doc);
              })}>노드 추가</button>
              <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => edit((text) => {
                const doc = readRunGraphYaml(text);
                removeRunGraphNode(doc, nodeId);
                return writeRunGraphYaml(doc);
              })}>노드 삭제</button>
              <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => edit((text) => {
                const doc = readRunGraphYaml(text);
                setRunGraphNodeKind(doc, nodeId, selectedKind);
                setRunGraphNodeRecipe(doc, nodeId, recipe);
                return writeRunGraphYaml(doc);
              })}>kind/recipe</button>
              {formNodeId && <label className="text-[11px] text-text-tertiary">실패 시 다음 노드
                <select aria-label="실패 시 다음 노드" value={failTarget} disabled={failBlocked !== null} title={failBlocked ?? undefined} onChange={(event) => edit((text) => {
                  const doc = readRunGraphYaml(text);
                  setRunGraphFailTarget(doc, formNodeId, event.target.value || null);
                  return writeRunGraphYaml(doc);
                })} className="ml-1 text-xs">
                  <option value="">선택 안 함</option>
                  {targetIds.map((id) => <option key={id} value={id}>{id}</option>)}
                </select>
                {failBlocked && <span role="note" className="ml-1">{failBlocked}</span>}
              </label>}
              <input aria-label="간선 from" value={edgeFrom} onChange={(event) => setEdgeFrom(event.target.value)} placeholder="from" className="w-20 rounded border border-border px-1 text-xs" />
              <input aria-label="간선 결과" value={edgeOutcome} onChange={(event) => setEdgeOutcome(event.target.value)} placeholder="결과" className="w-16 rounded border border-border px-1 text-xs" />
              <input aria-label="간선 to" value={edgeTo} onChange={(event) => setEdgeTo(event.target.value)} placeholder="to" className="w-20 rounded border border-border px-1 text-xs" />
              <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => edit((text) => {
                const doc = readRunGraphYaml(text);
                addRunGraphEdge(doc, { from: edgeFrom, outcome: edgeOutcome, to: edgeTo });
                return writeRunGraphYaml(doc);
              })}>간선 추가</button>
              <button type="button" className="rounded border border-border px-2 py-1 text-xs" onClick={() => edit((text) => {
                const doc = readRunGraphYaml(text);
                removeRunGraphEdge(doc, edgeFrom, edgeOutcome);
                return writeRunGraphYaml(doc);
              })}>간선 삭제</button>
              <button type="button" onClick={() => {
                if (editable && selected && currentYaml !== null) save.mutate({ savingId: selected, savingYaml: currentYaml });
              }} disabled={currentYaml === null || save.isPending}
                className="rounded bg-accent px-2 py-1 text-xs text-white">저장</button>
            </>
          )}
        </div>
        {!sharedPalette && kinds.isError && <p role="status" className="px-3 py-1 text-xs text-warning">어휘 목록을 불러오지 못해 코어 팔레트를 표시합니다.</p>}
        {(validationError || saveError) && <p role="alert" className="px-3 py-1 text-xs text-error">{validationError || saveError}</p>}
        {ignoredKeys.length > 0 && <p role="status" className="px-3 py-1 text-xs text-warning">무시되는 키: {ignoredKeys.join(' · ')}</p>}
        {previewOpen && <section aria-label="Template YAML" className="max-h-64 shrink-0 overflow-auto border-b border-border px-3 py-2 text-xs">
          {raw.isPending && <p role="status">Loading template YAML…</p>}
          {raw.isError && <p role="alert">Could not load template YAML. <button type="button" onClick={() => { void raw.refetch(); }}>Retry</button></p>}
          {raw.data?.id === selected && raw.data.source === 'core' && <pre>{raw.data.yaml}</pre>}
        </section>}
        {clone.isError && <p role="alert" className="px-3 py-1 text-xs text-error">{errorText(clone.error)}</p>}
        {detail.isError && <p role="alert" className="p-4 text-xs text-error">그래프를 불러오지 못했습니다.</p>}
        {detail.isLoading && <p className="p-4 text-xs text-text-tertiary">불러오는 중…</p>}
        {!editable && selected !== null && !flatSupported && <p role="alert" className="p-4 text-xs text-error">정적 그래프 화면을 사용할 수 없습니다.</p>}
        {!editable && flat.isLoading && <p role="status" className="p-4 text-xs text-text-tertiary">정적 그래프를 불러오는 중…</p>}
        {!editable && flat.isError && <p role="alert" className="p-4 text-xs text-error">정적 그래프를 불러오지 못했습니다.</p>}
        {runChoices && runChoices.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1 text-xs" data-testid="run-overlay-bar">
            <label className="text-[11px] text-text-tertiary">지난 런
              <select aria-label="지난 런 되감기" value={runIndex} onChange={(event) => { setRunIndex(Number(event.target.value)); setCut(null); setStageNode(null); }} className="ml-1 text-xs">
                {runChoices.map((run, index) => <option key={run.runId} value={index}>{run.runId}{run.startedAt ? ` · ${run.startedAt}` : ''}</option>)}
              </select>
            </label>
            {ledger?.eventsUnreadable && <span role="alert">This run's recorded steps could not be read.</span>}
            {ledger && !ledger.eventsUnreadable && ledger.steps.length === 0 && <span role="status">This run has no recorded steps.</span>}
            {feedLedger.isError && <span role="alert" className="text-error">{feedLedger.error instanceof NexusApiError && feedLedger.error.status === 404 ? 'No record is available for this run.' : 'Could not load the record for this run. Choose another run.'}</span>}
            {feedLedger.data?.recordNotice && <span role="status" data-testid="run-record-notice" className="text-warning">{feedLedger.data.recordNotice}</span>}
            {feedLedger.isLoading && <span role="status" className="text-text-tertiary">원장 읽는 중…</span>}
            {overlay && stops.length > 1 && (
              <label className="text-[11px] text-text-tertiary">걸음
                <input type="range" aria-label="걸음 되감기" min={0} max={stops.length - 1}
                  value={Math.max(0, stops.findIndex((seq) => seq >= overlay.upto))}
                  onChange={(event) => { const seq = stops[Number(event.target.value)]!; setCut(seq >= overlay.lastSeq ? null : seq); setStageNode(null); }}
                  className="ml-1 align-middle" />
                <span className="ml-1 font-mono">{overlay.upto}/{overlay.lastSeq}</span>
              </label>
            )}
            {overlay && overlay.appended.length > 0 && <span style={{ color: APPENDED_COLOR }}>런 중 생김 {overlay.appended.length}</span>}
          </div>
        )}
        {feedList.data?.id === selected && <QualityBoard key={`quality-${selected}`} runs={feedList.data.runs} unreadable={feedList.data.unreadable} />}
        {ledger?.graphWarnings?.length ? (
          <div role="status" data-testid="run-graph-warnings" className="border-b border-border px-3 py-1 text-xs text-warning">
            {ledger.graphWarnings.map((warning, index) => <p key={`${warning.path}-${index}`}>{warning.path}: {warning.message}</p>)}
          </div>
        ) : null}
        {overlay?.newerDraft && (
          <p role="status" data-testid="run-overlay-newer-draft" className="border-b border-border px-3 py-1 text-xs text-warning">
            {versionMissing
              ? <>이 런은 옛 판({overlay.graphVersion?.slice(0, 12)})으로 돌았는데 그 판 그래프가 없다 — 지금 판에 배지를 그리지 않는다 · 새 초안 있음</>
              : <>이 런은 옛 판({overlay.graphVersion?.slice(0, 12)})으로 돌았다 — 배지는 그 판 위에 · 새 초안 있음</>}
          </p>
        )}
        {flow && (
          <ReactFlow key={selected ?? ''} nodes={nodes}
            onNodeClick={editable || nodes.some((node) => node.data.onOpenStage || node.data.run?.state === 'failed') ? (_event, selectedNode) => {
              const badge = overlay?.nodes[selectedNode.id];
              if (badge?.state === 'failed' && selected && ledger && !versionMissing) {
                setDiagnostic({ graph: selected, run: ledger.runId, node: selectedNode.id, seq: badge.seq });
                return;
              }
              if (editable) setNodeId(selectedNode.id);
              (selectedNode.data as RunNodeView | undefined)?.onOpenStage?.();
            } : undefined}
            edges={edges} nodeTypes={NODE_TYPES} edgeTypes={TIDY_EDGE_TYPES} fitView
            nodesDraggable={false} nodesConnectable={false} elementsSelectable={editable || nodes.some((node) => node.data.run?.state === 'failed')}
            edgesReconnectable={false} deleteKeyCode={null} nodesFocusable={editable || nodes.some((node) => node.data.run?.state === 'failed')} edgesFocusable={false}
            defaultEdgeOptions={EDGE_OPTIONS}
            className="!bg-surface">
            <Background />
            <Controls showInteractive={false} />
          </ReactFlow>
        )}
        {shownDiagnostic && <section data-testid="run-step-diagnostic" aria-label="Step diagnostic" className="border-t border-border p-3 text-xs">
          <strong>{shownDiagnostic.node}</strong>
          <p>{shownDiagnostic.reason?.trim() || 'No diagnostic recorded.'}</p>
          <button type="button" onClick={() => setDiagnostic(null)}>Close</button>
        </section>}
        {stage && stagePolicy && (
          <section aria-label="Elan stage" className="absolute inset-0 z-10 flex flex-col overflow-auto bg-surface">
            <button type="button" className="self-end px-3 py-2 text-xs" onClick={() => setStageNode(null)}>Back to canvas</button>
            <ElanStage key={`${stage.organ}:${stage.gen}`} replay={{ state: stage, policy: stagePolicy }} />
          </section>
        )}
        </>
        )}
      </section>
    </div>
  );
}

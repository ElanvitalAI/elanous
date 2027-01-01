'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { Background, Controls, Handle, Position, ReactFlow, type Connection, type NodeProps } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { stringify as stringifyYaml } from 'yaml';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { NexusApiError, type GraphKindEntry, type NexusClient } from '@/nexus/client';
import { graphEditorHref, graphEditorNodeGroups, resolveGraphEditorMode, type GraphEditorMode, type GraphEditorNodeGroup } from './graph-editor-mode';
import { WorkflowsPanel } from '@/components/workflows/WorkflowsPanel';
import { CanvasAgentCatalog } from '@/components/workflows/CanvasAgentCatalog';
import { RunGraphView } from '@/components/workflows/RunGraphView';
import { GraphCanvasEditor, type GraphCanvasContext } from './GraphCanvasEditor';
import { grantCanvasGraphAccess, shareableCanvasGraphId, type GraphAccessClient } from './graph-canvas-save';
import { GraphRunControl } from './GraphRunControl';
import type { GraphRun } from '@/lib/graph-run-api';
import { WeavePlayControl } from './WeavePlayControl';
import { WeavePlayPanel } from './WeavePlayPanel';
import { WeaveQualityBoard } from './WeaveQualityBoard';
import { emptySession, type WeavePlaySession } from './weave-play-model';
import type { NodeRunStatus } from '@/components/workflows/run-status-helpers';
import { GraphWizardChat, GraphWizardEntry } from './GraphWizardChat';
import type { WizardClient } from './graph-wizard';
import { useWizardCanvas } from './use-wizard-canvas';
import { addNode, emptyGraph, fromYaml, setTerminal, toYaml, validateGraph, type CanvasGraph } from './graph-canvas-model';
import { addNode as addWorkflowNode } from '@/components/workflows/workflow-graph-mutations';
import type { WorkflowDefinitionLike, NodeVariant } from '@/components/workflows/workflow-graph-layout';
import { workflowText } from '../../../../../src/ui/workflow-brand';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import { useOperator } from '@/lib/use-operator';
import { useKorean, useWords } from '@/lib/screen-words';
import { nodeKindName } from './node-kind-words';

/** Every node of the palette has the same box, whatever its name. */
const CHIP = 'flex h-8 w-28 items-center justify-center rounded-lg border border-border bg-card px-2 text-xs';

function PaletteContents({ groups, onAdd }: { groups: GraphEditorNodeGroup[]; onAdd?: (entry: GraphKindEntry) => void }) {
  const t = useWords();
  const face = (entry: GraphKindEntry) => {
    const name = nodeKindName(entry.kind, t);
    return <span className="truncate">{name}{entry.plugin && name === entry.kind && <> <small>{entry.plugin}</small></>}</span>;
  };
  return <>
    <strong>{t('Node palette')}</strong>
    <div className="flex flex-wrap gap-4">
      {groups.map((group) => (
        <section key={group.graph} aria-label={t(group.label)} className="min-w-0 flex-1">
          <h2 className="mb-1 font-semibold">{t(group.label)}</h2>
          <div className="flex flex-wrap items-center gap-2">
            {group.kinds.map((entry) => (
              onAdd ? <button key={`${entry.graph}:${entry.kind}`} type="button" title={entry.description} data-graph={entry.graph}
                aria-label={t('Add {group}: {kind}', { group: t(group.label), kind: nodeKindName(entry.kind, t) })} onClick={() => onAdd(entry)}
                className={`${CHIP} hover:bg-muted`}>{face(entry)}</button>
                : <span key={`${entry.graph}:${entry.kind}`} title={entry.description} data-graph={entry.graph}
                  className={CHIP}>{face(entry)}</span>
            ))}
          </div>
          {group.fallback && <p role="status" className="mt-1 text-warning">{t('The list of node kinds could not be read. The basic ones are shown.')}</p>}
        </section>
      ))}
    </div>
  </>;
}

export function GraphEditorPalette({ groups, onAdd }: { groups: GraphEditorNodeGroup[]; onAdd?: (entry: GraphKindEntry) => void }) {
  const t = useWords();
  const count = groups.reduce((total, group) => total + group.kinds.length, 0);
  return <>
    <details className="border-b border-border px-3 py-2 text-xs min-[640px]:hidden" aria-label={t('Node palette')}>
      <summary className="cursor-pointer">{t('Add a node ({count})', { count })}</summary>
      <div className="mt-2"><PaletteContents groups={groups} onAdd={onAdd} /></div>
    </details>
    <div className="hidden max-h-64 shrink-0 overflow-y-auto border-b border-border px-3 py-2 text-xs min-[640px]:block" aria-label={t('Node palette')}>
      <PaletteContents groups={groups} onAdd={onAdd} />
    </div>
  </>;
}

type SharedNode = { id: string; graph: GraphEditorMode; kind: string; x: number; y: number; workflow?: string };

/** The run-graph library canvas: a new empty graph, or a «mine» graph opened for editing.
 *  `wizardPrompt` — GRAPH-WIZARD: the line typed on the «말로 만들기» entry, sent as the chat's first turn. */
type CanvasSession = { key: number; graph?: CanvasGraph; saved: boolean; wizardPrompt?: string; film?: boolean };

/** A client without the wizard (a stub) answers like an older daemon. */
function wizardClientOf(client: NexusClient): WizardClient {
  const ask = client.graphWizard;
  return ask ? { graphWizard: (body, opts) => ask(body, opts) } : { graphWizard: async () => { throw new NexusApiError(404, '/v1/graphs/wizard', null); } };
}

/** `?mode=harness&wizard=<prompt>` — the entry hands its prompt to the run-graph canvas. */
export function graphWizardHref(prompt: string): string {
  return `${graphEditorHref('harness')}&wizard=${encodeURIComponent(prompt)}`;
}
type SharedEdge = { from: string; to: string };

function NodeCard({ data }: NodeProps) {
  const node = data as SharedNode;
  const t = useWords();
  return <div className="w-44 rounded-lg border border-border bg-background px-3 py-2 text-xs" data-graph={node.graph}>
    <Handle type="target" position={Position.Left} />
    <span>{node.graph === 'workflow' ? t('Work nodes') : t('Run step nodes')} · <span title={node.kind}>{nodeKindName(node.kind, t)}</span></span>
    <div className="truncate font-mono" title={node.id}>{node.id}</div>
    <Handle type="source" position={Position.Right} />
  </div>;
}
const NODE_TYPES = { shared: NodeCard };

/** Project each wire vocabulary from the same visible canvas; neither format is sent to the other's endpoint. */
function wireGraph(graph: GraphEditorMode, name: string, nodes: SharedNode[], edges: SharedEdge[]): string {
  const owned = nodes.filter((node) => node.graph === graph);
  if (graph === 'workflow') {
    let definition: WorkflowDefinitionLike = { name, nodes: [] };
    for (const node of owned) {
      if (node.kind.includes(':')) {
        definition = { ...definition, nodes: [...definition.nodes, { id: node.id, kind: node.kind, inputs: {} }] };
      } else if (node.kind === 'subworkflow') {
        definition = { ...definition, nodes: [...definition.nodes, { id: node.id, kind: 'subworkflow', workflow: node.workflow!, inputs: {} }] };
      } else {
        definition = addWorkflowNode(definition, node.kind as NodeVariant, { id: node.id });
      }
    }
    definition = { ...definition, nodes: definition.nodes.map((node) => ({
      ...node, ...((edges.filter((edge) => edge.to === node.id && owned.some((source) => source.id === edge.from)).length)
        ? { depends_on: edges.filter((edge) => edge.to === node.id && owned.some((source) => source.id === edge.from)).map((edge) => edge.from) } : {}),
    })) };
    return stringifyYaml(definition);
  }
  let result = emptyGraph(name);
  for (const node of owned) result = addNode(result, { kind: node.kind, id: node.id, x: node.x, y: node.y }).graph;
  result = { ...result, edges: edges.filter((edge) => owned.some((node) => node.id === edge.from) && owned.some((node) => node.id === edge.to))
    .map((edge) => ({ ...edge, outcome: '' })) };
  if (result.nodes.length) result = setTerminal(result, result.nodes[result.nodes.length - 1]!.id, true);
  return toYaml(result);
}

function SharedGraphCanvas({ groups, client }: { groups: GraphEditorNodeGroup[]; client: NexusClient }) {
  const t = useWords();
  const [nodes, setNodes] = useState<SharedNode[]>([]);
  const [edges, setEdges] = useState<SharedEdge[]>([]);
  const [names, setNames] = useState<Record<GraphEditorMode, string>>({ workflow: '', harness: '' });
  const [saved, setSaved] = useState<Record<GraphEditorMode, string>>({ workflow: '', harness: '' });
  const [messages, setMessages] = useState<Record<GraphEditorMode, string>>({ workflow: '', harness: '' });
  const [busy, setBusy] = useState(false);
  // What each graph said when it was last saved (an empty canvas = nothing to lose).
  const [savedAs, setSavedAs] = useState<Partial<Record<GraphEditorMode, string>>>({});
  const drawing = (graph: GraphEditorMode, ownNodes: SharedNode[] = nodes, ownEdges: SharedEdge[] = edges) => JSON.stringify([
    ownNodes.filter((node) => node.graph === graph), ownEdges.filter((edge) => ownNodes.some((node) => node.graph === graph && node.id === edge.from))]);
  useUnsavedEdit((['workflow', 'harness'] as const).some((graph) => drawing(graph) !== (savedAs[graph] ?? drawing(graph, [], []))));
  function add(entry: GraphKindEntry) {
    setNodes((current) => {
      const prefix = `${entry.graph}-${entry.kind.split(':').pop()!.replace(/[^a-zA-Z0-9-]/g, '-')}`;
      let index = 1;
      while (current.some((node) => node.id === `${prefix}-${index}`)) index++;
      return [...current, { graph: entry.graph, kind: entry.kind, id: `${prefix}-${index}`,
        x: 40 + (current.length % 5) * 210, y: 40 + Math.floor(current.length / 5) * 130 }];
    });
  }
  async function check(graph: GraphEditorMode, save: boolean) {
    const name = names[graph].trim();
    if (!name || !nodes.some((node) => node.graph === graph)) { setMessages((current) => ({ ...current, [graph]: t('A graph needs a name and at least one node.') })); return; }
    if (graph === 'workflow' && nodes.some((node) => node.graph === graph && node.kind === 'subworkflow' && !node.workflow?.trim())) {
      setMessages((current) => ({ ...current, [graph]: t('Say which workflow each inner workflow stands for.') }));
      return;
    }
    const yaml = wireGraph(graph, name, nodes, edges);
    if (graph === 'harness') {
      const local: CanvasGraph = fromYaml(yaml);
      // Validation reads every known kind, not the audience-filtered palette (WEAVE-PALETTE-NO-HQ-KITS-1213).
      const result = validateGraph(local, groups.find((group) => group.graph === graph)!.known.map((entry) => entry.kind));
      if (!result.ok) { setMessages((current) => ({ ...current, [graph]: result.issues.map((issue) => issue.message).join(', ') })); return; }
    }
    setBusy(true);
    try {
      const result = await client.validateGraph(graph, yaml);
      if (!result.ok) {
        setMessages((current) => ({ ...current, [graph]: result.errors.map((error) => error.message).join(', ') }));
        return;
      }
      if (save) {
        if (graph === 'workflow') await client.saveWorkflow(name, { yaml, scope: 'project' });
        else if (saved.harness === name) await client.putRunGraphYaml(name, yaml);
        else await client.createRunGraph(name, yaml);
        setSaved((current) => ({ ...current, [graph]: name }));
        setSavedAs((current) => ({ ...current, [graph]: drawing(graph) }));
      }
      setMessages((current) => ({ ...current, [graph]: save ? t('It is saved.') : t('No problem was found.') }));
    } catch (error) {
      setMessages((current) => ({ ...current, [graph]: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(false);
    }
  }
  const flowNodes = nodes.map((node) => ({ id: node.id, type: 'shared', position: { x: node.x, y: node.y }, data: node }));
  const flowEdges = edges.map((edge) => ({ id: `${edge.from}:${edge.to}`, source: edge.from, target: edge.to }));
  return <div className="flex min-h-0 flex-1 flex-col">
    <GraphEditorPalette groups={groups} onAdd={add} />
    {nodes.filter((node) => node.graph === 'workflow' && node.kind === 'subworkflow').map((node) => (
      <label key={node.id} className="px-3 py-1 text-xs">{t('{id} stands for workflow', { id: node.id })}
        <input aria-label={t('{id} stands for workflow', { id: node.id })} value={node.workflow ?? ''}
          onChange={(event) => setNodes((current) => current.map((item) => item.id === node.id ? { ...item, workflow: event.target.value } : item))}
          className="ml-2 rounded border border-border bg-background px-2 py-1" />
      </label>
    ))}
    <div className="flex flex-wrap gap-4 border-b border-border px-3 py-2 text-xs">
      {groups.map((group) => <section key={group.graph} aria-label={t('{group}: check and save', { group: t(group.label) })} className="flex flex-wrap items-center gap-2">
        <label>{t('{group} name', { group: t(group.label) })} <input aria-label={t('{group} name', { group: t(group.label) })} value={names[group.graph]}
          onChange={(event) => setNames((current) => ({ ...current, [group.graph]: event.target.value }))}
          className="rounded border border-border bg-background px-2 py-1" /></label>
        <button type="button" disabled={busy} onClick={() => { void check(group.graph, false); }}>{t('Check for problems')}</button>
        <button type="button" disabled={busy} onClick={() => { void check(group.graph, true); }}>{t('Save')}</button>
        {messages[group.graph] && <span role="status">{messages[group.graph]}</span>}
      </section>)}
    </div>
    <div className="min-h-[300px] flex-1" aria-label={t('Graph canvas')}>
      <ReactFlow nodes={flowNodes} edges={flowEdges} nodeTypes={NODE_TYPES} fitView
        onNodesChange={(changes) => {
          const removed = new Set(changes.filter((change) => change.type === 'remove').map((change) => change.id));
          setNodes((current) => current.filter((node) => !removed.has(node.id)).map((node) => {
            const moved = changes.find((change) => change.type === 'position' && change.id === node.id);
            return moved?.type === 'position' && moved.position ? { ...node, ...moved.position } : node;
          }));
          if (removed.size) setEdges((current) => current.filter((edge) => !removed.has(edge.from) && !removed.has(edge.to)));
        }}
        onEdgesChange={(changes) => {
          const removed = new Set(changes.filter((change) => change.type === 'remove').map((change) => change.id));
          if (removed.size) setEdges((current) => current.filter((edge) => !removed.has(`${edge.from}:${edge.to}`)));
        }}
        onConnect={(connection: Connection) => {
          const source = nodes.find((node) => node.id === connection.source);
          const target = nodes.find((node) => node.id === connection.target);
          if (source && target && source.id !== target.id && source.graph === target.graph)
            setEdges((current) => current.some((edge) => edge.from === source.id && edge.to === target.id) ? current : [...current, { from: source.id, to: target.id }]);
        }}>
        <Background /><Controls />
      </ReactFlow>
    </div>
  </div>;
}

export function GraphShareControl({ context, client }: { context: GraphCanvasContext | null; client: GraphAccessClient }) {
  const t = useWords();
  const [notice, setNotice] = useState<string | null>(null);
  const [recipient, setRecipient] = useState('');
  const [permission, setPermission] = useState<'view' | 'edit'>('view');
  const [busy, setBusy] = useState(false);
  const graphId = context ? shareableCanvasGraphId(context) : null;
  useEffect(() => { setNotice(null); setRecipient(''); }, [graphId]);
  async function grant() {
    if (!graphId || !recipient.trim() || busy) return;
    const grantedPermission = permission;
    setBusy(true);
    setNotice(null);
    try {
      await grantCanvasGraphAccess(client, graphId, recipient.trim(), grantedPermission);
      setNotice(grantedPermission === 'edit' ? t('The right to edit was given, and the server confirms it.') : t('The right to view was given, and the server confirms it.'));
    } catch (error) {
      setNotice(t('The right could not be given: {reason}', { reason: error instanceof Error ? error.message : String(error) }));
    } finally {
      setBusy(false);
    }
  }
  return <div className="ml-auto flex flex-wrap items-center gap-2">
    <label>{t('Token for sharing this graph')} <input aria-label={t('Token for sharing this graph')} autoComplete="off" value={recipient} onChange={(event) => { setRecipient(event.target.value); setNotice(null); }} className="rounded border border-border px-2 py-1" /></label>
    <button type="button" onClick={() => { setRecipient(`eg_${Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`); setNotice(null); }}
      className="rounded border border-border px-2 py-1">{t('Make a new token')}</button>
    <span>{t('Give the right first, then hand this token and the graph ID to the other person. They use it as the connection token and reach only this graph. Lists and runs are not shared.')}</span>
    <label>{t('What they may do')} <select aria-label={t('What they may do')} value={permission} onChange={(event) => { setPermission(event.target.value as 'view' | 'edit'); setNotice(null); }}>
      <option value="view">{t('View')}</option><option value="edit">{t('Edit')}</option>
    </select></label>
    {permission === 'edit' && <span role="note" className="font-semibold text-red-700 dark:text-red-400">{t('When you run a graph they changed, their commands run on this computer. Look at it before you run it.')}</span>}
    <button type="button" onClick={() => { void grant(); }} disabled={!graphId || !recipient.trim() || busy}
      title={graphId ? t('Give this right') : t('Unsaved changes cannot be shared. Save first.')}
      className="rounded border border-border px-2 py-1 disabled:opacity-50">{t('Give the right')}</button>
    {notice && <span role="status">{notice}</span>}
  </div>;
}

export function GraphEditor() {
  const t = useWords();
  const client = useOptionalNexusClient();
  return client ? <ConnectedGraphEditor client={client} /> :
    <div className="flex h-full min-h-0 flex-col">
      <header className="border-b border-border px-4 py-2"><h1 className="text-sm font-semibold">{t('Editor')}</h1></header>
      <p className="p-4 text-sm text-text-tertiary">{t('This screen is not connected to Elanous yet. Put its address in Settings.')}</p>
    </div>;
}

function ConnectedGraphEditor({ client }: { client: NexusClient }) {
  const t = useWords();
  const locale = useKorean() ? 'ko' : 'en';
  const operator = useOperator();
  const params = useSearchParams();
  const requestedMode = resolveGraphEditorMode(params?.get('mode') ?? null);
  const [mode, setMode] = useState<GraphEditorMode>(requestedMode);
  // A legacy deep link (`/workflows` → `?mode=workflow`) still opens that library; plain `/editor` opens the shared canvas.
  const [showLibrary, setShowLibrary] = useState(() => params?.get('mode') != null);
  useEffect(() => { setMode(requestedMode); }, [requestedMode]);
  const selectMode = useCallback((graph: GraphEditorMode) => {
    setMode(graph);
    if (typeof window !== 'undefined') window.history.replaceState(null, '', graphEditorHref(graph));
  }, []);
  const queries = useQueryClient();
  const [canvas, setCanvas] = useState<CanvasSession | null>(null);
  const [shareContext, setShareContext] = useState<GraphCanvasContext | null>(null);
  const [runStatus, setRunStatus] = useState<Record<string, NodeRunStatus> | undefined>(undefined);
  const [failureSelection, setFailureSelection] = useState<{ node: string } | null>(null);
  const [graphRun, setGraphRun] = useState<GraphRun | null>(null);
  const [graphFailure, setGraphFailure] = useState<{ node: string; reason: string } | null>(null);
  const [weavePlay, setWeavePlay] = useState<WeavePlaySession>(() => emptySession(''));
  const onWeavePlay = useCallback((update: (session: WeavePlaySession) => WeavePlaySession) => setWeavePlay(update), []);
  const [selectedPack, setSelectedPack] = useState('');
  const packs = useQuery({ queryKey: ['graph-wizard-packs'], queryFn: () => client.getGraphWizardPacks!(),
    enabled: mode === 'harness' && Boolean(client.getGraphWizardPacks), retry: false });
  const wizard = useWizardCanvas();
  const [wizardDriven, setWizardDriven] = useState(false);
  const openCanvas = useCallback((session: Omit<CanvasSession, 'key'>) => {
    wizard.reset();
    setWizardDriven(Boolean(session.wizardPrompt));
    setShareContext(null);
    setCanvas({ key: Date.now(), ...session });
  }, [wizard.reset]);
  const wizardParam = params?.get('wizard') ?? null;
  const handledWizardParam = useRef<string | null>(null);
  useEffect(() => {
    if (mode !== 'harness' || !wizardParam || handledWizardParam.current === wizardParam) return;
    handledWizardParam.current = wizardParam;
    setShowLibrary(true);
    openCanvas({ saved: false, wizardPrompt: wizardParam });
  }, [mode, wizardParam, openCanvas]);
  // The film window shows its film here (film-route.ts).
  const filmAsked = useRef(false);
  useEffect(() => {
    if (mode !== 'harness' || filmAsked.current || params?.get('film') !== '1') return;
    filmAsked.current = true;
    setShowLibrary(true);
    openCanvas({ saved: false, film: true });
  }, [mode, params, openCanvas]);
  const onRunStatus = useCallback((status: Record<string, NodeRunStatus> | undefined) => {
    setGraphRun(null);
    setGraphFailure(null);
    setRunStatus(status);
  }, []);
  const onGraphRunStatus = useCallback((status: Record<string, NodeRunStatus> | undefined, run?: GraphRun) => {
    setGraphRun(run ?? null);
    if (!run) setGraphFailure(null);
    setRunStatus(status);
  }, []);
  const workflowKinds = useQuery({ queryKey: ['graph-kinds', 'workflow'], queryFn: () => client.getGraphKinds('workflow'), retry: false });
  const harnessKinds = useQuery({ queryKey: ['graph-kinds', 'harness'], queryFn: () => client.getGraphKinds('harness'), retry: false });
  // WEAVE-PALETTE-NO-HQ-KITS-1213 — kit:* and other `audience: hq` kinds only with Settings → Advanced.
  const { advanced } = useDesktopShell();
  const groups = useMemo(() => graphEditorNodeGroups([...(workflowKinds.data?.kinds ?? []), ...(harnessKinds.data?.kinds ?? [])], { advanced }), [workflowKinds.data, harnessKinds.data, advanced]);
  const palette = groups.find((group) => group.graph === mode)!.kinds;
  const knownKinds = groups.find((group) => group.graph === mode)!.known;
  const fallback = groups.find((group) => group.graph === mode)!.fallback;
  const openLibrary = (graph: GraphEditorMode) => {
    if (graph !== mode) { setCanvas(null); setShareContext(null); setRunStatus(undefined); selectMode(graph); }
    setShowLibrary(true);
  };
  const onCanvasChange = useCallback((context: GraphCanvasContext) => {
    wizard.onChange(context);
    setShareContext(context);
  }, [wizard.onChange]);
  // What the canvas shows counts, also when the film was chosen in the file dialog; until it has opened, what it was opened for.
  const filmShown = shareContext?.graphId ? shareContext.film === true : canvas?.film === true;
  return <div className="flex h-full min-h-0 flex-col">
    <header className="flex items-center gap-3 border-b border-border px-4 py-2">
      <h1 className="text-sm font-semibold">{t('Editor')}</h1>
      <button type="button" aria-pressed={!showLibrary} onClick={() => { setShowLibrary(false); if (typeof window !== 'undefined') window.history?.replaceState(null, '', '/app/editor/'); }}>{t('Shared canvas')}</button>
      <button type="button" aria-pressed={showLibrary && mode === 'workflow'} onClick={() => openLibrary('workflow')}>{workflowText('workflow.list', locale)}</button>
      <button type="button" aria-pressed={showLibrary && mode === 'harness'} onClick={() => openLibrary('harness')}>{t('Run graphs')}</button>
    </header>
    <div className={showLibrary ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}><CanvasAgentCatalog client={client} /><SharedGraphCanvas groups={groups} client={client} /></div>
    {showLibrary && <div className="flex min-h-0 flex-1 flex-col">
      {!(mode === 'harness' && canvas) && <GraphWizardEntry onStart={(prompt) => {
        selectMode('harness');
        openCanvas({ saved: false, wizardPrompt: prompt });
      }} />}
      {mode === 'workflow' ? <WorkflowsPanel palette={palette} weaveDraftId={params?.get('weaveDraft') ?? null} /> : canvas ? <>
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
          <button type="button" onClick={() => { setCanvas(null); setShareContext(null); setRunStatus(undefined); }}>{t('← Back to the graphs')}</button>
          {/* A film is a file of this computer: it has no right to give and needs no knowledge pack. */}
          {!filmShown && <GraphShareControl key={canvas.key} context={shareContext} client={client} />}
          {fallback && <span role="status">{t('The list of node kinds could not be read. The basic ones are shown.')}</span>}
        </div>
        {!filmShown && <div className="border-b border-border px-3 py-2 text-xs">
          <label htmlFor="knowledge-pack">{t('Knowledge for the nodes · installed packs')}</label>
          <select id="knowledge-pack" value={selectedPack} onChange={(event) => setSelectedPack(event.target.value)}
            className="ml-2 rounded border border-border bg-background px-2 py-1">
            <option value="">{t('No pack')}</option>
            {(packs.data?.packs ?? []).map((pack) => <option key={pack.id} value={pack.id}>{pack.title} ({pack.id})</option>)}
          </select>
          {packs.isError && <span role="status">{t('The installed packs could not be read.')}</span>}
        </div>}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col max-lg:overflow-y-auto">
            <GraphCanvasEditor key={canvas.key} palette={palette} knownKinds={knownKinds} client={client} wizardMode={wizardDriven}
              {...(canvas.graph ? { initialGraph: canvas.graph, initialSaved: canvas.saved } : {})}
              {...(canvas.film ? { openFilm: true } : {})}
              {...(runStatus ? { nodeStatus: runStatus } : {})}
              onFailedNodeClick={(node) => {
                if (graphRun) {
                  const first = graphRun.nodes.find((entry) => entry.nodeId === node && !entry.ok && entry.error?.trim());
                  setGraphFailure({ node, reason: first?.error ?? 'No error was recorded.' });
                } else setFailureSelection({ node });
              }}
              {...(wizard.replace ? { replace: wizard.replace } : {})}
              {...(wizard.highlight ? { highlight: wizard.highlight } : {})} nodeLabels={wizard.labels}
              {...(wizard.steps ? { wizardSteps: wizard.steps } : {})} onChange={onCanvasChange}
              installedPacks={packs.data?.packs} onKnowledgePackChange={setSelectedPack}
              renderActions={(context) => operator ? <><GraphRunControl context={context} client={client} onStatus={onGraphRunStatus} />
                <WeavePlayControl context={context} client={client} session={weavePlay} onSession={onWeavePlay} onStatus={onRunStatus} /></> : null}
              onSaved={() => { void queries.invalidateQueries({ queryKey: ['run-graphs'] }); }} />
            {operator && graphFailure && <div role="status" data-el="weave.graph-run.failure"><strong>{graphFailure.node}</strong>: {graphFailure.reason}</div>}
            {operator && (canvas.saved || shareContext?.saved) && shareContext?.graphId && <WeaveQualityBoard client={client} graphId={shareContext.graphId} />}
            {operator && <WeavePlayPanel session={weavePlay} client={client} graph={shareContext?.graph ?? null} onSession={onWeavePlay} onStatus={onRunStatus} failureSelection={failureSelection} />}
          </div>
          <GraphWizardChat key={canvas.key} client={wizardClientOf(client)} current={wizard.current} laid={wizard.laid} {...(selectedPack ? { packId: selectedPack } : {})}
            onApply={(graph, added, autoLayout, labels, steps) => { setWizardDriven(true); wizard.apply(graph, added, autoLayout, labels, steps); }} onRestore={wizard.restore}
            {...(canvas.wizardPrompt ? { initialPrompt: canvas.wizardPrompt } : {})} />
        </div>
      </> : <RunGraphView palette={palette}
        onNewGraph={() => openCanvas({ saved: false })}
        onOpenInCanvas={(_id, yaml) => openCanvas({ graph: fromYaml(yaml), saved: true })} />}
    </div>}
  </div>;
}

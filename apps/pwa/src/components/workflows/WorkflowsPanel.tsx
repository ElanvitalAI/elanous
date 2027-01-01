// Archon-port T2A (2026-05-08) — PWA /workflows top-level panel.
//
// Single-page editor with a 3-pane layout:
//   left   : workflow list (project/global/builtin grouped)
//   center : raw YAML textarea (no CodeMirror dep — keeps the bundle
//            light; live validation via debounced API call gives
//            inline feedback that's good enough for MVP)
//   right  : run panel (arguments input + Run button + last run
//            event log + outputs)
//
// Phase 2 (T2B, deferred) will replace the textarea with a ReactFlow
// visual builder. The list + run panel survive that move.

'use client';

import { copyWorkflowDraft, newWorkflowNameProblem, withWorkflowName, workflowIsReadonly, workflowSaveErrorText } from './workflow-save';
import { exportFileName, readonlyExportFileName, readonlyExportYaml } from './workflow-file';
import { phonePaneFor, type PhonePane } from './phone-pane';
import { playWeave } from '@/lib/weave-play-api';
import { useOperator } from '@/lib/use-operator';
import { useUnsavedEdit } from '@/lib/unsaved-edit';
import { emptySession } from '../editor/weave-play-model';
import { afterFreezeApplied, applyV2Draft, canSaveDraft, checkV2Draft, createLayoutSaver, importDroppedFile, listV2, openChatDraft, openV2, plainV2Issue, saveRefusal, saveV2Layout, v2GraphIdOf, type V2Session } from './graph-v2-session';
import { workflowBrand, workflowText } from '../../../../../src/ui/workflow-brand';
import { useKorean, useWords } from '@/lib/screen-words';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  GitBranch,
  Play,
  Save,
  Download,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Loader2,
  FileCode2,
  GitGraph,
  History,
  Bell,
  Sparkles,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';
import {
  useWorkflows,
  useWorkflow,
  useSaveWorkflow,
  useDeleteWorkflow,
  useValidateWorkflow,
  useStartWorkflow,
  useWorkflowRun,
  useWorkflowRuns,
  usePendingApprovals,
  useWorkflowEvents,
} from '@/nexus/hooks/use-workflows';
import { useNexusClient, useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import type {
  GraphKindEntry,
  WorkflowSummary,
  WorkflowRunEvent,
} from '@/nexus/client';
import { WorkflowGraph } from './WorkflowGraph';
import { WorkflowCreateModal } from './WorkflowCreateModal';
import { WorkflowHistoryPanel } from './WorkflowHistoryPanel';
import { WeaveFreezeStrip } from './WeaveFreezeStrip';
import { GraphV2HistoryPanel } from './GraphV2HistoryPanel';
import { WorkflowPublishPanel } from './WorkflowPublishPanel';
import { WorkflowNLPrompt } from './WorkflowNLPrompt';
import { WorkflowNodeEditor } from './WorkflowNodeEditor';
import { resolveWorkflowAutomationRunsPerMonth, workflowHasEnabledSchedule } from './cost-badges';
import { NodeRunPanel } from './NodeRunPanel';
import { ChatPreviewPanel } from './ChatPreviewPanel';
import {
  definitionToYaml,
  deleteNode as defDeleteNode,
  safeParseWorkflowYaml,
} from './workflow-graph-mutations';
import { extractNodeStatuses, pickLatestRun } from './run-status-helpers';
import { detectCycle, groupIssuesByNodeId } from './validation-helpers';
import { RunsListPanel } from './RunsListPanel';
import { ApprovalModal } from './ApprovalModal';
import { LEFT_RAIL_WIDTH_PX, RIGHT_RAIL_WIDTH_PX, usePanelLayout } from './usePanelLayout';

const PHONE_QUERY = '(max-width: 639px)';

/** Below this the 320 px run panel leaves the weave itself too narrow: its buttons stack and «Save» falls below the window (12-25, 1100x700 window). */
const NARROW_QUERY = '(max-width: 899px)';

function useMedia(query: string): boolean {
  const subscribe = useCallback((onChange: () => void) => {
    const media = typeof window === 'undefined' ? undefined : window.matchMedia?.(query);
    media?.addEventListener('change', onChange);
    return () => media?.removeEventListener('change', onChange);
  }, [query]);
  return useSyncExternalStore(subscribe, () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches, () => false);
}

const SOURCE_LABEL: Record<WorkflowSummary['source'], string> = {
  project: 'In this project',
  global: 'For every project',
  builtin: 'Came with Elanous',
};

export function WorkflowsPanel({ palette, GraphComponent, weaveDraftId }: {
  palette?: GraphKindEntry[];
  GraphComponent?: typeof WorkflowGraph;
  weaveDraftId?: string | null;
} = {}) {
  // SSG safety (Archon-port follow-up · 2026-05-08): the static export
  // prerenders this page without a NexusProvider in scope, so any
  // `useNexusClient`-bound hook would throw and abort `next build`.
  // We gate the heavy panel behind an optional-client check; settings
  // cards (ConnectTokenCard / QuickSetupCard / WelcomeCard) use the
  // same pattern. The placeholder is also what real users without a
  // configured baseUrl see on first paint.
  const optionalClient = useOptionalNexusClient();
  if (!optionalClient) return <WorkflowsUnconfigured />;
  return <WorkflowsPanelInner palette={palette} GraphComponent={GraphComponent} weaveDraftId={weaveDraftId ?? null} />;
}

function WorkflowsUnconfigured() {
  const locale = useKorean() ? 'ko' : 'en';
  const t = useWords();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <GitBranch className="h-8 w-8 text-text-tertiary" />
      <h2 className="text-base font-semibold">{workflowBrand(locale)}</h2>
      <p className="max-w-md text-sm text-text-tertiary">
        {workflowText('workflow.unconfigured', locale)}
      </p>
      <a
        href="/app/settings/"
        className="rounded-md border border-border px-3 py-1 text-sm text-text-primary hover:bg-surface-elevated"
      >
        {t('Settings')}
      </a>
    </div>
  );
}

function WorkflowsPanelInner({ palette, GraphComponent, weaveDraftId }: {
  palette?: GraphKindEntry[];
  GraphComponent?: typeof WorkflowGraph;
  weaveDraftId: string | null;
}) {
  const GraphCanvas = GraphComponent ?? WorkflowGraph;
  const operator = useOperator();
  const nexusClientForCredentials = useNexusClient();
  const locale = useKorean() ? 'ko' : 'en';
  const t = useWords();
  const list = useWorkflows();
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const isPhone = useMedia(PHONE_QUERY);
  const [requestedPhonePane, setRequestedPhonePane] = useState<PhonePane | null>(null);
  const phonePane = phonePaneFor(requestedPhonePane, selectedName);
  const [previewWorkflow, setPreviewWorkflow] = useState<string | null>(null);
  const [draftYaml, setDraftYaml] = useState<string>('');
  const [screenPlay, setScreenPlay] = useState<string | null>(null);
  const [screenPlaying, setScreenPlaying] = useState(false);
  const playScreenDraft = async () => {
    const id = v2GraphIdOf(draftYaml);
    if (!operator || !id || !weaveDraftId) return;
    setScreenPlaying(true);
    try {
      const defaults = emptySession(id);
      const result = await playWeave(nexusClientForCredentials, id, { yaml: draftYaml, weaveDraftId, universe: 'sim', edges: { count: 5, seed: defaults.edgeSeed } });
      setScreenPlay(result.ok ? (result.edges?.repairs?.find(row => row.suggestion.includes(' · Step '))?.suggestion ?? `Play: ${result.play.status}`) : result.error);
    } finally { setScreenPlaying(false); }
  };
  const [draftForName, setDraftForName] = useState<string | null>(null);
  const [args, setArgs] = useState<string>('');
  const [manualValues, setManualValues] = useState<Record<string, string>>({});
  const [manualError, setManualError] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [creatingNew, setCreatingNew] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  // CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP — a graph.yaml v2 draft goes to the daemon's v2 door, not /v1/workflows.
  const [v2Session, setV2Session] = useState<V2Session | null>(null);
  const [importBadges, setImportBadges] = useState<Array<{ nodeId: string | null; text: string }>>([]);
  // WEAVE-FREEZE-APPEND — the run whose end strip the editor shows (typed or pasted run id · cleared on another graph).
  const [freezeRunInput, setFreezeRunInput] = useState('');
  const [freezeRunId, setFreezeRunId] = useState<string | null>(null);
  const [storedV2, setStoredV2] = useState<Array<{ id: string; hash: string }>>([]);
  /** The latest draft text, readable from async continuations (a reply must not overwrite an edit made meanwhile). */
  const draftRef = useRef('');
  draftRef.current = draftYaml;
  const refreshStoredV2 = useCallback(() => {
    listV2(nexusClientForCredentials).then(setStoredV2, () => setStoredV2([]));
  }, [nexusClientForCredentials]);
  useEffect(() => { refreshStoredV2(); }, [refreshStoredV2]);
  // Keep the YAML subview available for raw edits; open the existing graph editor first.
  const [editorMode, setEditorMode] = useState<'yaml' | 'graph'>('graph');
  // §5.2 follow-up — Active Runs view replaces the editor pane
  // entirely while toggled. Picking a run row swaps it back to the
  // editor with the run loaded into the right panel.
  const [showRunsList, setShowRunsList] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showPublish, setShowPublish] = useState(false);
  // ROADMAP Tier 1 W1 (2026-05-11) — natural-language workflow generator.
  const [showNLPrompt, setShowNLPrompt] = useState(false);
  // ROADMAP Tier 1 W2 (2026-05-11) — inline node editor selection.
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // ROADMAP Tier 2 W5 (2026-05-11) — fitView target on issue click.
  // Bumped each time we want the graph to refocus (re-using the same
  // nodeId would short-circuit the effect; we pair it with a counter
  // to make repeat clicks fire).
  const [focusTarget, setFocusTarget] = useState<{ id: string; nonce: number } | null>(null);

  const detail = useWorkflow(selectedName ?? '', { enabled: !!selectedName && !creatingNew });
  // CLOSE-ASKS-WHEN-UNSURE — the draft is not what the server holds (the opened file, or the opened graph once it was stored).
  const storedYaml = selectedName ? (detail.data?.name === selectedName ? detail.data.yaml : undefined) : v2Session?.hash ? v2Session.baseYaml : undefined;
  useUnsavedEdit(draftYaml.trim() !== (storedYaml ?? '').trim());
  const save = useSaveWorkflow();
  const remove = useDeleteWorkflow();
  const validateMut = useValidateWorkflow();
  const startRun = useStartWorkflow();
  // Tier 2 W4 (2026-05-11) — list of run summaries powers the last-run
  // overlay on the graph. We look up the latest run for the currently
  // selected workflow (regardless of whether the user kicked it off in
  // this session) so the per-node ✓/✗/⏸/· dots show up the moment a
  // workflow is opened.
  const runsList = useWorkflowRuns();
  const latestRunForSelected = useMemo(() => {
    if (!selectedName || !runsList.data?.runs) return null;
    return pickLatestRun(runsList.data.runs, selectedName)?.runId ?? null;
  }, [selectedName, runsList.data?.runs]);
  // When the user starts a run in-session, prefer that (it's live
  // ahead of the runsList query revalidation). Otherwise fall back to
  // the latest run on disk.
  const overlayRunId = activeRunId ?? latestRunForSelected;
  const runDetail = useWorkflowRun(overlayRunId);
  const nodeStatuses = useMemo(() => {
    if (!runDetail.data?.events) return undefined;
    return extractNodeStatuses(runDetail.data.events);
  }, [runDetail.data?.events]);
  // §5.1 — when the active run is parked on an approval node, the
  // server registers it in the pending list. Polled @1s. The poll
  // also runs when no run is active so a user can see if any
  // background runs need approval (e.g. after closing + reopening
  // /workflows). The header bell shows the global count; the modal
  // is scoped to activeRunId so users don't get popups from runs
  // they aren't focused on.
  const pending = usePendingApprovals();
  // BACKLOG #9 + §15.8(b) — unified SSE-driven push for both approval
  // lifecycle (pendingApprovals) and run lifecycle (workflowRuns +
  // workflowRun(runId)). HANDOFF §4.2 follow-up consolidated the two
  // streams into one EventSource. Polling stays on as safety net.
  useWorkflowEvents();
  const activeApproval = useMemo(
    () => (pending.data?.pending ?? []).find((p) => p.runId === activeRunId) ?? null,
    [pending.data, activeRunId],
  );
  const pendingCount = pending.data?.pending.length ?? 0;
  const [approvalDismissed, setApprovalDismissed] = useState<Set<string>>(new Set());
  // Reset dismissal tracking when the active run flips so the modal
  // re-opens automatically on the new run's pending approval.
  useEffect(() => {
    setApprovalDismissed(new Set());
  }, [activeRunId]);
  /** Re-open the modal for the active run's approval (clears the
   *  dismiss flag for that runId). */
  const reopenActiveApproval = (): void => {
    if (!activeApproval) return;
    setApprovalDismissed((prev) => {
      const next = new Set(prev);
      next.delete(activeApproval.runId);
      return next;
    });
  };
  /** Click the bell when no active approval but other runs are
   *  waiting → switch the active run to the first pending one (the
   *  user wanted to see _some_ approval). */
  const handleBellClick = (): void => {
    if (activeApproval && approvalDismissed.has(activeApproval.runId)) {
      reopenActiveApproval();
      return;
    }
    const first = pending.data?.pending[0];
    if (first && first.runId !== activeRunId) {
      setActiveRunId(first.runId);
    }
  };

  // When the active workflow detail loads, hydrate the draft.
  useEffect(() => {
    if (creatingNew) return;
    if (detail.data?.yaml !== undefined && detail.data.name === selectedName) {
      setDraftYaml(detail.data.yaml);
      setDraftForName(selectedName);
    }
  }, [detail.data?.yaml, detail.data?.name, creatingNew, selectedName]);

  // Debounced live validation — fires 600ms after the last edit.
  // Caveat #5 follow-up (2026-05-08): in-flight requests are aborted
  // when the user keeps typing so a stale "Validating…" badge doesn't
  // outlive the typing burst that triggered it.
  const validateAbortRef = useRef<AbortController | null>(null);
  // CANVAS-WF-TO-V2 — a graph.yaml v2 draft is checked by the daemon's v2 checks, never the wf DAG validator (422).
  const [v2Check, setV2Check] = useState<{ yaml: string; ok: boolean; pending: boolean; issues: Array<{ check: string; path: string; message: string }> } | null>(null);
  // The draft is «v2» when its text says so OR it was opened/imported from the v2 door (an edit that breaks the text
  // — a syntax error, graph.id deleted for a moment — stays on the v2 checks, never falls back to the wf validator).
  const v2Mode = Boolean(v2GraphIdOf(draftYaml)) || (v2Session !== null && !selectedName && !creatingNew);
  useEffect(() => {
    if (!draftYaml.trim() || !v2Mode) return;
    let live = true;
    const t = setTimeout(() => {
      setV2Check({ yaml: draftYaml, ok: false, pending: true, issues: [] });
      checkV2Draft(nexusClientForCredentials, v2Session, draftYaml)
        .then((r) => { if (live) setV2Check({ yaml: draftYaml, ok: r.ok, pending: false, issues: r.issues }); })
        .catch((error: unknown) => { if (live) setV2Check({ yaml: draftYaml, ok: false, pending: false, issues: [{ check: 'request', path: '<root>', message: error instanceof Error ? error.message : String(error) }] }); });
    }, 600);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftYaml, v2Session?.id, v2Mode]);
  useEffect(() => {
    if (!draftYaml.trim() || v2Mode) return;
    const t = setTimeout(() => {
      validateAbortRef.current?.abort();
      const ctrl = new AbortController();
      validateAbortRef.current = ctrl;
      void validateMut
        .mutateAsync({ yaml: draftYaml, signal: ctrl.signal })
        .catch(() => undefined);
    }, 600);
    return () => {
      clearTimeout(t);
      validateAbortRef.current?.abort();
    };
    // We don't include validateMut in deps — the mutation hook is
    // stable and including it triggers a re-fire loop with TanStack
    // Query's referential equality.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftYaml, v2Mode]);

  const lists = useMemo(() => {
    const buckets: Record<WorkflowSummary['source'], WorkflowSummary[]> = {
      project: [],
      global: [],
      builtin: [],
    };
    for (const w of list.data?.workflows ?? []) {
      buckets[w.source].push(w);
    }
    return buckets;
  }, [list.data?.workflows]);

  const validation = validateMut.data?.validation;
  const v2Issues = useMemo(() => v2Check && !v2Check.ok && !v2Check.pending && v2Check.yaml === draftYaml
    ? v2Check.issues.map((issue) => ({ path: issue.path, message: plainV2Issue(issue, draftYaml, locale) })) : [], [v2Check, draftYaml, locale]);
  const issues = v2Mode ? v2Issues : validation && !validation.ok ? validation.issues : [];

  // ROADMAP Tier 2 W5 — group issues by nodeId for the inline ⚠ badge
  // and detect cycles on the local draft so the user sees the offending
  // loop without waiting for server validation to flag it. Parsing
  // failure (raw YAML still being typed) → no grouping / no cycle.
  const parsedForGraph = useMemo(
    () => (draftYaml.trim() ? safeParseWorkflowYaml(draftYaml) : null),
    [draftYaml],
  );
  const manualFields = useMemo(() => {
    const node = parsedForGraph?.nodes.find((item) => item.manualTrigger && typeof item.manualTrigger === 'object');
    const trigger = node?.manualTrigger as { fields?: Record<string, { label: string; required: boolean }> } | undefined;
    return trigger?.fields && typeof trigger.fields === 'object' ? Object.entries(trigger.fields).filter(([, field]) => field && typeof field.label === 'string' && typeof field.required === 'boolean') : [];
  }, [parsedForGraph]);
  const hasChatTrigger = !!parsedForGraph?.nodes.some((node) =>
    node.chatTrigger !== null && typeof node.chatTrigger === 'object' && !Array.isArray(node.chatTrigger),
  );
  const nodeIssues = useMemo(() => {
    if (!parsedForGraph || issues.length === 0) return undefined;
    return groupIssuesByNodeId(issues, parsedForGraph).byNodeId;
  }, [parsedForGraph, issues]);
  const cycleNodeIds = useMemo(() => {
    if (!parsedForGraph) return undefined;
    const cyc = detectCycle(parsedForGraph);
    return cyc.size > 0 ? cyc : undefined;
  }, [parsedForGraph]);

  const handleSelect = (name: string) => {
    setManualValues({});
    setManualError(null);
    setShowHistory(false);
    setShowPublish(false);
    setPreviewWorkflow(null);
    setDraftForName(null);
    setSelectedName(name);
    setRequestedPhonePane('canvas');
    setShowRunsList(false);
    setCreatingNew(false);
    setActiveRunId(null);
    setSelectedNodeId(null);
  };

  const handleNew = (yaml: string, suggestedName?: string) => {
    setManualValues({});
    setManualError(null);
    setShowHistory(false);
    setShowPublish(false);
    setPreviewWorkflow(null);
    setDraftForName(null);
    setCreatingNew(true);
    setRequestedPhonePane('canvas');
    setSelectedName(null);
    setNewName(suggestedName ?? '');
    setDraftYaml(yaml);
    setActiveRunId(null);
    setSelectedNodeId(null);
    setShowRunsList(false);
    setSaveError(null);
  };

  const handleExport = () => {
    if (!draftYaml.trim()) return;
    const url = URL.createObjectURL(new Blob([draftYaml], { type: 'application/x-yaml' }));
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = exportFileName(creatingNew ? newName : selectedName ?? '');
      document.body.appendChild(link);
      try { link.click(); } finally { link.remove(); }
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const handleReadonlyExport = () => {
    if (!draftYaml.trim()) return;
    setSaveError(null);
    try {
      const yaml = readonlyExportYaml(draftYaml);
      const url = URL.createObjectURL(new Blob([yaml], { type: 'application/x-yaml' }));
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = readonlyExportFileName(creatingNew ? newName : selectedName ?? '');
        document.body.appendChild(link);
        try { link.click(); } finally { link.remove(); }
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const isReadonly = !creatingNew && (detail.data?.source === 'builtin' || workflowIsReadonly(detail.data?.yaml ?? ''));

  const handleCopy = () => {
    if (!selectedName || !detail.data?.yaml || !isReadonly) return;
    try {
      const copy = copyWorkflowDraft(detail.data.yaml, selectedName, (list.data?.workflows ?? []).map((w) => w.name));
      setDraftYaml(copy.yaml);
      setNewName(copy.name);
      setCreatingNew(true);
      setSelectedName(null);
      setSelectedNodeId(null);
      setActiveRunId(null);
      setSaveError(null);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSave = async () => {
    if (isReadonly) return;
    setSaveError(null);
    if (v2GraphIdOf(draftYaml)) {
      try {
        const applied = await applyV2Draft(nexusClientForCredentials, v2Session, draftYaml);
        setV2Session(applied.session);
        refreshStoredV2();
      } catch (err) {
        setSaveError(saveRefusal(err, draftYaml, locale));
      }
      return;
    }
    if (creatingNew) {
      const problem = newWorkflowNameProblem(newName);
      if (problem) { setSaveError(problem); return; }
    }
    const targetName = creatingNew ? newName.trim() : selectedName;
    if (!targetName) return;
    // The daemon rejects a body whose `name:` differs from the path (422 name mismatch) —
    // a new workflow's YAML still says `my-workflow` until we write the typed name into it.
    const yaml = creatingNew ? withWorkflowName(draftYaml, targetName) : draftYaml;
    if (yaml !== draftYaml) setDraftYaml(yaml);
    try {
      await save.mutateAsync({
        name: targetName,
        body: { yaml, scope: 'project' },
      });
      setCreatingNew(false);
      setSelectedName(targetName);
      setDraftForName(targetName);
    } catch (err) {
      setSaveError(workflowSaveErrorText(err));
    }
  };

  /** `onlyIfDraft`: reopen only if the draft is still exactly this text when the version arrives (no edit is lost). */
  const handleOpenStoredV2 = async (id: string, onlyIfDraft?: string) => {
    setSaveError(null);
    if (v2Session?.id !== id) setFreezeRunId(null);
    try {
      const session = await openV2(nexusClientForCredentials, id);
      if (!session) { refreshStoredV2(); return; }
      if (onlyIfDraft !== undefined && draftRef.current !== onlyIfDraft) {
        setSaveError(t('The saved graph has a new version. Your draft is kept as it is. Open the graph from the list to see the new version.'));
        return;
      }
      setSelectedName(null);
      setCreatingNew(false);
      setDraftForName(null);
      setImportBadges([]);
      setSelectedNodeId(null);
      setDraftYaml(session.baseYaml);
      setV2Session(session);
      setRequestedPhonePane('canvas');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  // CANVAS-CHAT-TO-CANVAS — `?weaveDraft=<id>` (the chat card's «Open in Weave»): the chat's draft opens on this canvas as an
  // unapplied session. Its base is the stored version when the graph already exists (so [적용] is a diff), else the draft
  // itself (first version) — the same session rule as an imported file. Nothing is applied here.
  const [chatDraftNote, setChatDraftNote] = useState<{ yaml: string; request: string; screenRun?: true } | null>(null);
  const openedChatDraft = useRef<string | null>(null);
  useEffect(() => {
    if (!weaveDraftId || openedChatDraft.current === weaveDraftId) return;
    let live = true;
    void (async () => {
      try {
        const opened = await openChatDraft(nexusClientForCredentials, weaveDraftId);
        if (!live || !opened) return;
        openedChatDraft.current = weaveDraftId;
        setSelectedName(null);
        setCreatingNew(false);
        setDraftForName(null);
        setImportBadges([]);
        setSelectedNodeId(null);
        setDraftYaml(opened.draftYaml);
        setV2Session(opened.session);
        setChatDraftNote({ yaml: opened.draftYaml, request: opened.request, ...(opened.screenRun ? { screenRun: true } : {}) });
        setRequestedPhonePane('canvas');
      } catch (err) {
        if (live) setSaveError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => { live = false; };
  }, [weaveDraftId, nexusClientForCredentials]);

  // CANVAS-WF-TO-V2 ⊕ CANVAS-LAYOUT-FILE — a node drag on a stored v2 graph saves the coordinate sidecar only.
  const layoutSaver = useMemo(() => createLayoutSaver(
    (session, layoutYaml) => saveV2Layout(nexusClientForCredentials, session, layoutYaml),
    // A late answer lands only on the session (graph · version) it was drawn on — never over a newer one.
    (drawnOn, saved) => setV2Session((current) => current && current.id === drawnOn.id && current.hash === drawnOn.hash
      ? { ...current, ...(saved.layoutYaml ? { layoutYaml: saved.layoutYaml } : {}) } : current),
    (err) => setSaveError(err instanceof Error ? err.message : String(err)),
  ), [nexusClientForCredentials]);
  const handleV2Layout = (layoutYaml: string) => {
    if (!v2Session) return;
    void layoutSaver.push(v2Session, layoutYaml);
  };

  const handleImportFile = async (file: { name: string; text: string }) => {
    setSaveError(null);
    try {
      const { result, session } = await importDroppedFile(nexusClientForCredentials, file);
      setImportBadges(result.badges);
      if (result.graphYaml && session) {
        setDraftYaml(result.graphYaml);
        setV2Session(session);
        setSelectedNodeId(null);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRun = async () => {
    if (!selectedName) return;
    const missing = manualFields.filter(([name, field]) => field.required && !manualValues[name]?.trim());
    if (missing.length) { setManualError(`Please provide: ${missing.map(([, field]) => field.label).join(', ')}`); return; }
    setManualError(null);
    const runArgs = manualFields.length ? JSON.stringify(Object.fromEntries(manualFields.map(([name]) => [name, manualValues[name] ?? '']))) : args;
    try {
      const result = await startRun.mutateAsync({ name: selectedName, args: runArgs });
      setActiveRunId(result.runId);
    } catch {
      // surfaces in badge
    }
  };

  const handleDelete = async () => {
    if (!selectedName || isReadonly) return;
    if (detail.data?.source === 'builtin') return;
    const scope = detail.data?.source === 'global' ? 'global' : 'project';
    try {
      await remove.mutateAsync({ name: selectedName, scope });
      setSelectedName(null);
      setRequestedPhonePane('list');
      setPreviewWorkflow(null);
      setDraftForName(null);
      setDraftYaml('');
    } catch {
      // surfaces in badge
    }
  };

  const v2Draft = v2Mode;
  const v2Status = v2Check && v2Check.yaml === draftYaml ? (v2Check.pending ? 'pending' : v2Check.ok ? 'ok' : 'error') : 'idle';
  const validationStatus: 'ok' | 'error' | 'pending' | 'idle' = v2Draft ? v2Status :
    validateMut.isPending
      ? 'pending'
      : validation
        ? validation.ok
          ? 'ok'
          : 'error'
        : 'idle';

  // Ergonomic-port Tier E1.1 (2026-05-11) — pane layout state. Replaces
  // the hard-coded grid 3/6/3 with collapsible panes + drag-resize +
  // canvas-only toggle (N shortcut). Persisted to localStorage so the
  // user's preferred layout survives a reload.
  const savedLayout = usePanelLayout();
  // A narrow window starts with the run panel folded; opening it there is not kept as the wide window's choice.
  const isNarrow = useMedia(NARROW_QUERY);
  const [narrowRunOpen, setNarrowRunOpen] = useState(false);
  const layout = isNarrow ? { ...savedLayout, rightCollapsed: !narrowRunOpen, toggleRight: () => setNarrowRunOpen((open) => !open) } : savedLayout;
  const showLeft = isPhone ? phonePane === 'list' : !layout.canvasOnly;
  const showRight = isPhone ? phonePane === 'run' : !layout.canvasOnly;
  const showCenter = !isPhone || phonePane === 'canvas';
  const leftWidth = layout.leftCollapsed ? LEFT_RAIL_WIDTH_PX : layout.leftWidthPx;
  const rightWidth = layout.rightCollapsed ? RIGHT_RAIL_WIDTH_PX : layout.rightWidthPx;

  // Cmd/Ctrl + \ → canvas-only toggle. Skips when typing in an input /
  // textarea so the YAML editor / arguments box stay typeable.
  // (Tier E3.2 (2026-05-11): freed `N` for "new node" inside the
  // graph editor — see useKeyboardShortcuts wiring in WorkflowGraph.)
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== '\\') return;
      if (!(e.metaKey || e.ctrlKey)) return;
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || t?.isContentEditable) return;
      e.preventDefault();
      layout.toggleCanvasOnly();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [layout]);

  // Drag-to-resize divider. Captures pointer for the duration of the
  // drag so the cursor stays consistent and the move callback fires
  // even when the pointer briefly leaves the divider element.
  const startResize = useCallback(
    (side: 'left' | 'right', start: { clientX: number; pointerId: number; target: HTMLElement }) => {
      const initial = side === 'left' ? layout.leftWidthPx : layout.rightWidthPx;
      const setter = side === 'left' ? layout.setLeftWidth : layout.setRightWidth;
      const sign = side === 'left' ? 1 : -1;
      try {
        start.target.setPointerCapture(start.pointerId);
      } catch {
        // ignore — pointer capture is best-effort
      }
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - start.clientX;
        setter(initial + sign * dx);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        try {
          start.target.releasePointerCapture(start.pointerId);
        } catch {
          // ignore
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [layout],
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between border-b border-border px-4 py-3">
        <div className="flex items-center gap-2">
          <GitBranch className="h-4 w-4 text-text-tertiary" />
          <h1 className="text-sm font-semibold">{workflowBrand(locale)}</h1>
          <span className="text-xs text-text-tertiary">
            {t('{count} in the list', { count: list.data?.workflows.length ?? 0 })}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {!isPhone && (
            <>
              <button
                type="button"
                onClick={layout.toggleLeft}
                title={layout.leftCollapsed ? t('Show the list') : t('Hide the list')}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text-tertiary hover:bg-surface-elevated"
              >
                {layout.leftCollapsed ? <PanelLeftOpen className="h-3 w-3" /> : <PanelLeftClose className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={layout.toggleCanvasOnly}
                title={layout.canvasOnly ? t('Show everything again (⌘\\)') : t('Only the canvas (⌘\\)')}
                className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                  layout.canvasOnly
                    ? 'border-accent/50 bg-accent/15 text-accent'
                    : 'border-border text-text-tertiary hover:bg-surface-elevated'
                }`}
              >
                {layout.canvasOnly ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
              </button>
              <button
                type="button"
                onClick={layout.toggleRight}
                title={layout.rightCollapsed ? t('Show the run panel') : t('Hide the run panel')}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text-tertiary hover:bg-surface-elevated"
              >
                {layout.rightCollapsed ? <PanelRightOpen className="h-3 w-3" /> : <PanelRightClose className="h-3 w-3" />}
              </button>
            </>
          )}
          {pendingCount > 0 && (
            <button
              type="button"
              onClick={handleBellClick}
              title={
                activeApproval && approvalDismissed.has(activeApproval.runId)
                  ? t('Open the question again')
                  : t('Runs waiting for your answer: {count}', { count: pendingCount })
              }
              className="relative flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-[11px] text-warning hover:bg-warning/20"
            >
              <Bell className="h-3 w-3" />
              <span>{pendingCount}</span>
              <span className="absolute -right-1 -top-1 h-2 w-2 animate-pulse rounded-full bg-warning ring-2 ring-surface" />
            </button>
          )}
          <button
            type="button"
            onClick={() => { setShowRunsList((s) => !s); if (isPhone) setRequestedPhonePane('canvas'); }}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              showRunsList
                ? 'border-primary/40 bg-primary/15 text-primary'
                : 'border-border text-text-tertiary hover:bg-surface-elevated'
            }`}
          >
            <History className="h-3 w-3" />
            {showRunsList ? t('Editor') : t('All runs')}
          </button>
          <button
            type="button"
            onClick={() => setShowNLPrompt((v) => !v)}
            title={showNLPrompt ? t('Hide the AI box') : t('Say in words what it should do')}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              showNLPrompt
                ? 'border-accent/50 bg-accent/15 text-accent'
                : 'border-border text-text-tertiary hover:bg-surface-elevated'
            }`}
          >
            <Sparkles className="h-3 w-3" />
            AI
          </button>
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:bg-accent-hover transition-colors"
          >
            {t('+ New')}
          </button>
        </div>
      </header>

      {isPhone && (
        <nav aria-label={t('Parts of the editor')} role="tablist" className="flex border-b border-border">
          {([['list', t('List')], ['canvas', t('Graph')], ['run', t('Run')]] as const).map(([pane, label]) => (
            <button
              key={pane}
              type="button"
              role="tab"
              aria-selected={phonePane === pane}
              onClick={() => { setRequestedPhonePane(pane); if (pane === 'canvas') setShowRunsList(false); }}
              className={`min-w-0 flex-1 px-2 py-2 text-xs font-medium ${phonePane === pane ? 'border-b-2 border-accent text-text-primary' : 'text-text-tertiary'}`}
            >
              {label}
            </button>
          ))}
        </nav>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Left: list (collapsed → narrow rail with vertical chevron) */}
        {showLeft && (
          <aside
            style={isPhone ? undefined : { width: leftWidth }}
            className={`shrink-0 overflow-y-auto border-r border-border ${isPhone ? 'w-full min-w-0' : ''}`}
          >
            {!isPhone && layout.leftCollapsed ? (
              <button
                type="button"
                onClick={layout.toggleLeft}
                title={t('Show the list')}
                className="flex h-full w-full items-center justify-center text-text-tertiary hover:bg-surface-elevated"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            ) : (
              <>
                {storedV2.length > 0 && (
                  <div aria-label="graph.yaml v2" className="border-b border-border">
                    <h2 className="px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-text-tertiary">{workflowText('workflow.v2Group', locale)}</h2>
                    <ul>{storedV2.map((graph) => (
                      <li key={graph.id}>
                        <button type="button" title={`${graph.id}@${graph.hash.slice(0, 12)}`} onClick={() => { void handleOpenStoredV2(graph.id); }}
                          className={['block w-full px-3 py-1.5 text-left text-xs transition-colors',
                            v2Session?.id === graph.id ? 'bg-accent/15 text-text-primary' : 'text-text-secondary hover:bg-surface-elevated'].join(' ')}>
                          <div className="font-medium">{graph.id}</div>
                          <div className="truncate text-[11px] text-text-tertiary">v2 · {graph.hash.slice(0, 12)}</div>
                        </button>
                      </li>
                    ))}</ul>
                  </div>
                )}
                {(['project', 'global', 'builtin'] as const).map(scope => (
                  <WorkflowGroup
                    key={scope}
                    label={t(SOURCE_LABEL[scope])}
                    entries={lists[scope]}
                    selected={selectedName}
                    onSelect={handleSelect}
                  />
                ))}
              </>
            )}
          </aside>
        )}

        {/* Drag-resize divider between left + center */}
        {!isPhone && showLeft && !layout.leftCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('Width of the list')}
            onPointerDown={(e) =>
              startResize('left', { clientX: e.clientX, pointerId: e.pointerId, target: e.currentTarget })
            }
            className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-accent/30"
          />
        )}

        {/* Center: editor OR Runs list (§5.2 toggle via header) */}
        {showCenter && (
        <section className="flex min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
          {showRunsList ? (
            <RunsListPanel
              selectedRunId={activeRunId}
              onSelect={(runId, workflowName) => {
                setActiveRunId(runId);
                setPreviewWorkflow(null);
                setDraftForName(null);
                // Also load the run's workflow into the editor so the
                // user lands somewhere coherent when toggling back to
                // Editor view. No-op when the workflow has been
                // deleted in the meantime — the right panel still
                // shows the run by id from disk hydration.
                setSelectedName(workflowName);
                setCreatingNew(false);
                setShowRunsList(false);
                if (isPhone) setRequestedPhonePane('run');
              }}
            />
          ) : showHistory && !selectedName && !creatingNew && v2Session && v2Session.id === v2GraphIdOf(draftYaml) ? (
            <GraphV2HistoryPanel
              key={v2Session.id}
              id={v2Session.id}
              client={nexusClientForCredentials}
              activeHash={v2Session.hash}
              hasUnappliedEdits={draftYaml !== v2Session.baseYaml}
              onRestored={(session) => { setV2Session(session); setDraftYaml(session.baseYaml); refreshStoredV2(); }}
              onClose={() => setShowHistory(false)}
            />
          ) : showHistory && selectedName && !creatingNew ? (
            <WorkflowHistoryPanel
              key={selectedName}
              name={selectedName}
              onLoad={(yaml) => { setDraftYaml(yaml); setEditorMode('yaml'); }}
              onClose={() => setShowHistory(false)}
            />
          ) : showPublish && selectedName && !creatingNew ? (
            <WorkflowPublishPanel
              yaml={detail.data?.name === selectedName ? detail.data.yaml : ''}
              baseUrl={nexusClientForCredentials.baseUrl}
              onClose={() => setShowPublish(false)}
            />
          ) : (
          <>
          {showNLPrompt && (
            <WorkflowNLPrompt
              currentYaml={draftYaml}
              onClose={() => setShowNLPrompt(false)}
              onGenerated={(result) => {
                if (!result.yaml) return;
                setDraftYaml(result.yaml);
                if (result.definition?.name) {
                  // Generation produced a fresh workflow → flip into
                  // creatingNew so Save → PUT writes a new file.
                  setCreatingNew(true);
                  setPreviewWorkflow(null);
                  setDraftForName(null);
                  setSelectedName(null);
                  setNewName(result.definition.name);
                  setActiveRunId(null);
                }
              }}
            />
          )}
          {creatingNew && (
            <div className="border-b border-border px-3 py-2">
              <label className="block text-[11px] uppercase tracking-wide text-text-tertiary">
                {workflowText('workflow.nameField', locale)}
              </label>
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="my-workflow"
                className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm font-mono"
                autoFocus
              />
            </div>
          )}
          {!creatingNew && !selectedName && v2GraphIdOf(draftYaml) && (
            <div aria-label={t('Draft of graph.yaml v2')} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2">
              <span className="text-sm font-medium">{v2GraphIdOf(draftYaml)}</span>
              <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[11px] text-text-tertiary">
                {v2Session?.hash ? `v2 · ${v2Session.hash.slice(0, 12)}` : t('v2 · not applied yet')}
              </span>
              {chatDraftNote?.yaml === draftYaml && !(v2Session?.hash && v2Session.baseYaml === draftYaml) && (
                <span data-weave-chat-draft title={chatDraftNote.request} className="max-w-[40%] truncate rounded bg-surface-elevated px-1.5 py-0.5 text-[11px] text-text-tertiary">
                  {workflowText('workflow.chatCard.loaded', locale)} · {chatDraftNote.request}
                </span>
              )}
              <EditorModeToggle mode={editorMode} onChange={setEditorMode} />
              {operator && weaveDraftId && chatDraftNote?.screenRun && v2GraphIdOf(chatDraftNote.yaml) === v2GraphIdOf(draftYaml) && <button type="button" disabled={screenPlaying} onClick={() => void playScreenDraft()}>Play</button>}
              {operator && screenPlay && <span role="status">{screenPlay}</span>}
              {v2Session?.hash && (
                <form className="ml-auto flex items-center gap-1" onSubmit={(event) => { event.preventDefault(); setFreezeRunId(freezeRunInput.trim() || null); }}>
                  <input aria-label={t('Run ID')} value={freezeRunInput} onChange={(event) => setFreezeRunInput(event.target.value)} placeholder={t('Run ID')}
                    className="w-40 rounded border border-border bg-surface px-1 py-0.5 text-[11px]" />
                  <button type="submit" className="rounded-md border border-border px-2 py-0.5 text-[11px]">{t('Changes after a run')}</button>
                </form>
              )}
            </div>
          )}
          {!creatingNew && !selectedName && v2Session?.hash && freezeRunId && v2Session.id === v2GraphIdOf(draftYaml) && (
            <WeaveFreezeStrip
              key={`${v2Session.id}:${freezeRunId}`}
              graphId={v2Session.id}
              runId={freezeRunId}
              client={nexusClientForCredentials}
              onApplied={(hash) => {
                if (afterFreezeApplied({ draftYaml, session: v2Session }) === 'reopen') { void handleOpenStoredV2(v2Session.id, draftYaml); return; }
                setSaveError(t('The saved graph is now version {version}. Your draft is kept as it is. Open the graph from the list to see the new version.', { version: hash.slice(0, 12) }));
              }}
            />
          )}
          {!creatingNew && selectedName && (
            <div className="flex flex-wrap items-center justify-between gap-y-1 border-b border-border px-3 py-2">
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium">{selectedName}</span>
                {isReadonly && (
                  <span className="rounded bg-surface-elevated px-1.5 py-0.5 text-[11px] text-text-tertiary">
                    {detail.data?.source === 'builtin' ? t('Read-only (built in)') : t('Read-only')}
                  </span>
                )}
                {isReadonly && (
                  <button type="button" onClick={handleCopy}
                    className="rounded-md border border-border px-2 py-1 text-[11px] text-text-primary hover:bg-surface-elevated">
                    {t('Read-only: open a copy')}
                  </button>
                )}
                <EditorModeToggle mode={editorMode} onChange={setEditorMode} />
              </div>
              <div className="flex items-center gap-2">
                {draftForName === selectedName && detail.data?.name === selectedName && hasChatTrigger && (
                  <button
                    type="button"
                    onClick={() => { setPreviewWorkflow(selectedName); if (isPhone) setRequestedPhonePane('run'); else if (layout.rightCollapsed) layout.toggleRight(); }}
                    className="rounded-md border border-border px-2 py-1 text-xs text-text-primary hover:bg-surface-elevated"
                  >
                    {t('Try the chat')}
                  </button>
                )}
                <ValidationBadge status={validationStatus} />
              </div>
            </div>
          )}
          {editorMode === 'graph' && draftYaml.trim() ? (
            <div className="flex flex-1 flex-col overflow-hidden bg-surface">
              <div className={selectedNodeId ? 'flex-1 min-h-[180px] overflow-hidden' : 'flex-1 overflow-hidden'}>
                <GraphCanvas
                  palette={palette}
                  yaml={draftYaml}
                  editable={!isReadonly}
                  onChangeYaml={setDraftYaml}
                  onNodeClick={(id) => setSelectedNodeId(id)}
                  nodeStatuses={nodeStatuses}
                  nodeIssues={nodeIssues}
                  cycleNodeIds={cycleNodeIds}
                  focusNodeId={focusTarget?.id ?? null}
                  focusNonce={focusTarget?.nonce ?? 0}
                  onRun={selectedName && !creatingNew ? handleRun : undefined}
                  onImportFile={isReadonly ? undefined : handleImportFile}
                  onImportError={setSaveError}
                  layoutYaml={v2Session && v2Session.id === v2GraphIdOf(draftYaml) ? v2Session.layoutYaml ?? null : null}
                  onChangeLayout={v2Session?.hash && v2Session.id === v2GraphIdOf(draftYaml) ? handleV2Layout : undefined}
                />
              </div>
              {selectedNodeId && parsedForGraph?.nodes.some((node) => node.id === selectedNodeId) && (
                <div className="max-h-[50%] shrink-0 overflow-y-auto border-t border-border">
                  {!isReadonly && (
                    <WorkflowNodeEditor
                      definition={parsedForGraph}
                      nodeId={selectedNodeId}
                      palette={palette}
                      credentialsClient={nexusClientForCredentials}
                      onChange={(nextDef) => setDraftYaml(definitionToYaml(nextDef))}
                      onClose={() => setSelectedNodeId(null)}
                      onDelete={() => {
                        setDraftYaml(definitionToYaml(defDeleteNode(parsedForGraph, selectedNodeId)));
                        setSelectedNodeId(null);
                      }}
                    />
                  )}
                  {selectedName && !creatingNew && (
                    <NodeRunPanel
                      key={`${selectedName}:${selectedNodeId}`}
                      workflowName={selectedName}
                      nodeId={selectedNodeId}
                      events={runDetail.data?.events ?? []}
                      readOnly={isReadonly}
                      automationRunsPerMonth={resolveWorkflowAutomationRunsPerMonth(parsedForGraph)}
                      automationScheduled={workflowHasEnabledSchedule(parsedForGraph)}
                    />
                  )}
                </div>
              )}
            </div>
          ) : (
            <textarea
              value={draftYaml}
              onChange={(e) => setDraftYaml(e.target.value)}
              readOnly={isReadonly}
              placeholder={t('Pick a workflow on the left, or press + New')}
              spellCheck={false}
              className="flex-1 resize-none border-0 bg-surface px-3 py-2 font-mono text-xs leading-snug focus:outline-none"
            />
          )}
          {issues.length > 0 && (
            <ul className="max-h-32 overflow-y-auto border-t border-border bg-surface-elevated px-3 py-2 text-[11px]">
              {issues.slice(0, 8).map((issue, i) => {
                // ROADMAP Tier 2 W5 — clickable issue rows. When the
                // path resolves to a specific node, clicking jumps the
                // graph to it via fitView. Otherwise (root-level) the
                // row is static.
                const nodeId = parsedForGraph
                  ? (nodeIssues && Object.entries(nodeIssues).find(([, arr]) => arr.includes(issue))?.[0])
                    ?? null
                  : null;
                const clickable = !!nodeId;
                return (
                  <li
                    key={i}
                    className={`flex items-start gap-1.5 text-error ${
                      clickable ? 'cursor-pointer hover:bg-surface' : ''
                    }`}
                    {...(clickable
                      ? {
                          onClick: () => {
                            setEditorMode('graph');
                            setFocusTarget((prev) => ({
                              id: nodeId!,
                              nonce: (prev?.nonce ?? 0) + 1,
                            }));
                          },
                          role: 'button',
                          tabIndex: 0,
                        }
                      : {})}
                    title={clickable ? t('Go to node {id}', { id: nodeId! }) : undefined}
                  >
                    <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span>
                      <span className="font-mono text-text-tertiary">
                        {issue.path || '(root)'}
                      </span>{' '}
                      {issue.message}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-3 py-2">
            {isReadonly && <span className="mr-auto rounded bg-surface-elevated px-2 py-0.5 text-[11px] text-text-tertiary">{t('Read-only')}</span>}
            {saveError && <p role="alert" className="mr-auto whitespace-pre-line text-[11px] text-error">{saveError}</p>}
            {importBadges.length > 0 && (
              <ul aria-label={t('Left for you after the import')} className="mr-auto text-[11px] text-amber-600">
                {importBadges.map((badge, index) => <li key={`${badge.nodeId ?? 'graph'}-${index}`}>{badge.text}</li>)}
              </ul>
            )}
            {!selectedName && !creatingNew && v2Session?.hash && v2Session.id === v2GraphIdOf(draftYaml) && (
              <button
                type="button"
                onClick={() => { setShowPublish(false); setShowHistory(true); }}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text-primary hover:bg-surface-elevated"
              >
                <History className="h-3 w-3" />
                {t('Applied versions')}
              </button>
            )}
            {selectedName && !creatingNew && (
              <button
                type="button"
                onClick={() => { setShowPublish(false); setShowHistory(true); }}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text-primary hover:bg-surface-elevated"
              >
                <History className="h-3 w-3" />
                {t('Earlier versions')}
              </button>
            )}
            {selectedName && !creatingNew && (
              <button
                type="button"
                onClick={() => { setShowHistory(false); setShowPublish(true); }}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text-primary hover:bg-surface-elevated"
              >
                {t('Publish this')}
              </button>
            )}
            {selectedName && !isReadonly && !creatingNew && (
              <button
                type="button"
                onClick={handleDelete}
                disabled={isReadonly || remove.isPending}
                className="flex items-center gap-1 rounded-md border border-error/40 px-2 py-1 text-[11px] text-error hover:bg-error/10 disabled:opacity-50"
              >
                <Trash2 className="h-3 w-3" />
                {t('Delete')}
              </button>
            )}
            <button
              type="button"
              onClick={handleExport}
              disabled={!draftYaml.trim()}
              className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text-primary hover:bg-surface-elevated disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              {t('Save as a file')}
            </button>
            <button
              type="button"
              onClick={handleReadonlyExport}
              disabled={!draftYaml.trim()}
              title={t('Saves a copy of this draft as a file, marked read-only')}
              className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-text-primary hover:bg-surface-elevated disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              {t('Save a read-only copy as a file')}
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={!canSaveDraft({ selectedName, creatingNew, isReadonly, pending: save.isPending, draftYaml })}
              className="flex items-center gap-1 rounded-md bg-primary px-3 py-1 text-[11px] font-medium text-primary-foreground hover:bg-accent-hover disabled:opacity-50"
            >
              {save.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
              {t('Save')}
            </button>
          </footer>
          </>
          )}
        </section>
        )}

        {/* Drag-resize divider between center + right */}
        {!isPhone && showRight && !layout.rightCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('Width of the run panel')}
            onPointerDown={(e) =>
              startResize('right', { clientX: e.clientX, pointerId: e.pointerId, target: e.currentTarget })
            }
            className="w-1 shrink-0 cursor-col-resize bg-transparent hover:bg-accent/30"
          />
        )}

        {/* Right: run panel (collapsed → narrow rail) */}
        {showRight && (
          <aside
            style={isPhone ? undefined : { width: rightWidth }}
            className={`flex shrink-0 flex-col overflow-hidden border-l border-border ${isPhone ? 'w-full min-w-0' : ''}`}
          >
            {!isPhone && layout.rightCollapsed ? (
              <button
                type="button"
                onClick={layout.toggleRight}
                title={t('Show the run panel')}
                className="flex h-full w-full items-center justify-center text-text-tertiary hover:bg-surface-elevated"
              >
                <PanelRightOpen className="h-4 w-4" />
              </button>
            ) : previewWorkflow && previewWorkflow === selectedName && draftForName === selectedName && detail.data?.name === selectedName && hasChatTrigger && !creatingNew ? (
              <ChatPreviewPanel key={previewWorkflow} workflow={previewWorkflow} onClose={() => setPreviewWorkflow(null)} />
            ) : (
              <>
                <div className="border-b border-border px-3 py-2">
                  {manualFields.length ? manualFields.map(([name, field]) => (
                    <label key={name} className="mb-2 block text-[11px] text-text-tertiary">
                      {field.label}{field.required ? ' *' : ''}
                      <textarea
                        value={manualValues[name] ?? ''}
                        onChange={(e) => { setManualValues((values) => ({ ...values, [name]: e.target.value })); setManualError(null); }}
                        className="mt-1 w-full rounded-md border border-border bg-surface px-2 py-1 text-xs"
                      />
                    </label>
                  )) : <>
                    <label className="block text-[11px] uppercase tracking-wide text-text-tertiary">
                      {t('What to give it')}
                    </label>
                    <input
                      type="text"
                      value={args}
                      onChange={(e) => setArgs(e.target.value)}
                      placeholder={t('Reaches the steps as $ARGUMENTS')}
                      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-xs"
                    />
                  </>}
                  {manualError && <p role="alert" className="text-xs text-error">{manualError}</p>}
                  <button
                    type="button"
                    onClick={handleRun}
                    disabled={!selectedName || creatingNew || startRun.isPending}
                    className="mt-2 flex w-full items-center justify-center gap-1 rounded-md bg-primary px-2 py-1.5 text-[11px] font-medium text-primary-foreground hover:bg-accent-hover disabled:opacity-50"
                  >
                    {startRun.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Play className="h-3 w-3" />}
                    {t('Run')}
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto px-3 py-2 text-[11px]">
                  {!activeRunId && (
                    <p className="text-text-tertiary">{t('Nothing is running. Press Run to start.')}</p>
                  )}
                  {activeRunId && runDetail.data && (
                    <RunEventList
                      runId={activeRunId}
                      events={runDetail.data.events}
                      ok={runDetail.data.ok}
                      outputs={runDetail.data.outputs}
                    />
                  )}
                </div>
              </>
            )}
          </aside>
        )}
      </div>
      {showCreateModal && (
        <WorkflowCreateModal
          onApply={handleNew}
          onOpenAI={() => { setShowCreateModal(false); setShowRunsList(false); setShowNLPrompt(true); }}
          onClose={() => setShowCreateModal(false)}
        />
      )}
      {activeApproval && !approvalDismissed.has(activeApproval.runId) && (
        <ApprovalModal
          runId={activeApproval.runId}
          message={activeApproval.message}
          onDismiss={() =>
            setApprovalDismissed((prev) => {
              const next = new Set(prev);
              next.add(activeApproval.runId);
              return next;
            })
          }
        />
      )}
    </div>
  );
}

function WorkflowGroup({
  label,
  entries,
  selected,
  onSelect,
}: {
  label: string;
  entries: WorkflowSummary[];
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  const t = useWords();
  if (entries.length === 0) return null;
  return (
    <div className="border-b border-border">
      <h2 className="px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
        {label}
      </h2>
      <ul>
        {entries.map(entry => (
          <li key={entry.path}>
            <button
              type="button"
              onClick={() => onSelect(entry.name)}
              className={[
                'block w-full px-3 py-1.5 text-left text-xs transition-colors',
                selected === entry.name
                  ? 'bg-accent/15 text-text-primary'
                  : 'text-text-secondary hover:bg-surface-elevated',
              ].join(' ')}
              title={entry.path}
            >
              <div className="font-medium">{entry.name}</div>
              <div className="truncate text-[11px] text-text-tertiary">
                {t('Nodes: {count}', { count: entry.nodeCount })}
              </div>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EditorModeToggle({
  mode,
  onChange,
}: {
  mode: 'yaml' | 'graph';
  onChange: (m: 'yaml' | 'graph') => void;
}) {
  const t = useWords();
  return (
    <div className="flex items-center rounded-md border border-border text-[11px]">
      <button
        type="button"
        onClick={() => onChange('yaml')}
        className={`flex items-center gap-1 px-2 py-0.5 ${
          mode === 'yaml' ? 'bg-surface-elevated text-text-primary' : 'text-text-tertiary'
        }`}
      >
        <FileCode2 className="h-3 w-3" />
        YAML
      </button>
      <button
        type="button"
        onClick={() => onChange('graph')}
        className={`flex items-center gap-1 px-2 py-0.5 ${
          mode === 'graph' ? 'bg-surface-elevated text-text-primary' : 'text-text-tertiary'
        }`}
      >
        <GitGraph className="h-3 w-3" />
        {t('Graph')}
      </button>
    </div>
  );
}

function ValidationBadge({ status }: { status: 'ok' | 'error' | 'pending' | 'idle' }) {
  const t = useWords();
  if (status === 'pending') {
    return (
      <span className="flex items-center gap-1 text-[11px] text-text-tertiary">
        <Loader2 className="h-3 w-3 animate-spin" />
        {t('Checking')}
      </span>
    );
  }
  if (status === 'ok') {
    return (
      <span className="flex items-center gap-1 text-[11px] text-success">
        <CheckCircle2 className="h-3 w-3" />
        {t('No problems')}
      </span>
    );
  }
  if (status === 'error') {
    return (
      <span className="flex items-center gap-1 text-[11px] text-error">
        <AlertCircle className="h-3 w-3" />
        {t('Has problems')}
      </span>
    );
  }
  return null;
}

function RunEventList({
  runId,
  events,
  ok,
  outputs,
}: {
  runId: string;
  events: WorkflowRunEvent[];
  ok: boolean | undefined;
  outputs: Record<string, unknown>;
}) {
  const t = useWords();
  return (
    <div className="space-y-2 font-mono">
      <div className="text-[11px] text-text-tertiary">runId: {runId}</div>
      <ul className="space-y-1">
        {events.map((ev, i) => (
          <li key={i} className="flex items-start gap-1.5">
            <span className="mt-0.5 h-1.5 w-1.5 rounded-full bg-text-tertiary" />
            <span className="break-all">
              <span className="text-text-tertiary">{ev.type}</span>
              {ev.nodeId && <span className="ml-1">{ev.nodeId}</span>}
              {ev.reason && <span className="ml-1 text-text-tertiary">— {ev.reason}</span>}
              {ev.error && <span className="ml-1 text-error">— {ev.error}</span>}
              {ev.result?.ok === false && (
                <span className="ml-1 text-error">— {ev.result.error ?? t('It failed')}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {ok === true && (
        <div className="rounded-md bg-success/10 px-2 py-1 text-[11px] text-success">
          {t('Done · results from {count} nodes', { count: Object.keys(outputs).length })}
        </div>
      )}
      {ok === false && (
        <div className="rounded-md bg-error/10 px-2 py-1 text-[11px] text-error">
          {t('It failed')}
        </div>
      )}
      {Object.keys(outputs).length > 0 && (
        <RunOutputs outputs={outputs} />
      )}
    </div>
  );
}

/** Caveat (2026-05-08 dogfood): the previous run panel showed event
 *  types but never the actual node output bodies. For a successful
 *  quick-summary run the user could see "completed · 2 node outputs"
 *  but had no way to read what `route-to-digest` actually produced.
 *  This collapsed accordion exposes the per-node output (truncated to
 *  4 KB so a verbose LLM response doesn't blow out the layout). */
function RunOutputs({ outputs }: { outputs: Record<string, unknown> }) {
  const t = useWords();
  return (
    <details className="mt-2 rounded-md border border-border bg-surface-elevated">
      <summary className="cursor-pointer select-none px-2 py-1 text-[11px] font-semibold text-text-tertiary">
        {t('Results ({count})', { count: Object.keys(outputs).length })}
      </summary>
      <ul className="space-y-1 px-2 pb-2 pt-1 font-mono text-[11px]">
        {Object.entries(outputs).map(([nodeId, value]) => (
          <li key={nodeId} className="rounded bg-surface px-2 py-1">
            <div className="text-[11px] uppercase tracking-wide text-text-tertiary">
              {nodeId}
            </div>
            <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap break-all">
              {formatOutput(value)}
            </pre>
          </li>
        ))}
      </ul>
    </details>
  );
}

const OUTPUT_PREVIEW_LIMIT = 4_096;

function formatOutput(value: unknown): string {
  if (value === null || value === undefined) return '(no output)';
  if (typeof value === 'string') {
    return value.length > OUTPUT_PREVIEW_LIMIT
      ? `${value.slice(0, OUTPUT_PREVIEW_LIMIT)}\n…(truncated · ${value.length} chars)`
      : value;
  }
  try {
    const json = JSON.stringify(value, null, 2);
    return json.length > OUTPUT_PREVIEW_LIMIT
      ? `${json.slice(0, OUTPUT_PREVIEW_LIMIT)}\n…(truncated · ${json.length} chars)`
      : json;
  } catch {
    return String(value);
  }
}

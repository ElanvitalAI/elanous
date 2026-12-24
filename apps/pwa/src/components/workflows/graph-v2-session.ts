// CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP (page side) — the /workflows editor's session with the daemon's v2 door
// (src/nexus/api/graphs-v2-api.ts): open the active version · [적용] a draft (base → next = one new version ⊕ a history
// row) · read the history · roll back · import a dropped file. The editor keeps one `V2Session` = the version it started
// from, so every apply sends the right base (a stale base is refused by the daemon, never overwritten).
// Pure: no React, no window — the client is passed in.
import { workflowText } from '../../../../../src/ui/workflow-brand';
import { parse as parseYaml } from 'yaml';
import type { GraphImportDropResponse, GraphV2ApplyResponse, GraphV2Client, GraphV2HistoryRow } from '../../../../../src/nexus/api/graphs-v2-wire';

export type { GraphV2Client };


/** The version the canvas started from: its id, its text (the next apply's base) and its hash (null = not stored yet). */
export interface V2Session { id: string; baseYaml: string; hash: string | null; /** The stored coordinate sidecar (graph-layout/v1) — absent = auto-placement. */ layoutYaml?: string }

/** The graph id of a v2 text, or null when the text is not graph.yaml v2. */
export function v2GraphIdOf(yaml: string): string | null {
  try {
    const doc = parseYaml(yaml) as { apiVersion?: unknown; graph?: { id?: unknown } } | null;
    return doc?.apiVersion === 'elanous.dev/graph/v2' && typeof doc.graph?.id === 'string' && doc.graph.id ? doc.graph.id : null;
  } catch { return null; }
}

function status(error: unknown): number | undefined {
  const value = (error as { status?: unknown } | null)?.status;
  return typeof value === 'number' ? value : undefined;
}

/** Open the active version of a stored v2 graph (null = the daemon has never stored it). */
export async function openV2(client: GraphV2Client, id: string): Promise<V2Session | null> {
  try {
    const version = await client.getGraphV2(id);
    return { id: version.id, baseYaml: version.yaml, hash: version.hash, ...(version.layout ? { layoutYaml: version.layout } : {}) };
  } catch (error) {
    if (status(error) === 404) return null;
    throw error;
  }
}

/** The stored v2 graphs the canvas can reopen. */
export async function listV2(client: GraphV2Client): Promise<Array<{ id: string; hash: string }>> {
  return (await client.listGraphsV2()).graphs;
}

/**
 * [적용]: send the session's base and the draft. Without a session for this graph (a stored graph edited from text),
 * the base is the daemon's active version — never the edited draft. The returned session starts from what was applied.
 */
export async function applyV2Draft(
  client: GraphV2Client, session: V2Session | null, draftYaml: string, why = 'canvas edit',
): Promise<{ session: V2Session; response: GraphV2ApplyResponse }> {
  const id = v2GraphIdOf(draftYaml);
  if (!id) throw new Error('graph.yaml v2 (apiVersion elanous.dev/graph/v2 · graph.id) 가 아닙니다');
  const known = session && session.id === id ? session : await openV2(client, id);
  const base = known ? known.baseYaml : draftYaml;
  const response = await client.applyGraphV2(id, { baseYaml: base, nextYaml: draftYaml, why });
  // The coordinates stay with the graph across an apply (the daemon keeps the sidecar; the next drag re-binds it).
  const layoutYaml = known?.layoutYaml;
  return { session: { id, baseYaml: draftYaml, hash: response.hash, ...(layoutYaml ? { layoutYaml } : {}) }, response };
}

/** A node moved on a stored v2 graph: write the sidecar only (the graph version does not move). Returns the stored text. */
export async function saveV2Layout(client: GraphV2Client, session: V2Session, layoutYaml: string): Promise<V2Session> {
  if (!session.hash) throw new Error('아직 적용 전인 v2 초안 — 먼저 [적용] 하면 좌표가 저장됩니다');
  const saved = await client.putGraphV2Layout(session.id, layoutYaml, session.hash);
  return { ...session, ...(saved.layout ? { layoutYaml: saved.layout } : {}) };
}

/** Live validation of a v2 draft through the daemon's v2 checks (never the wf DAG validator). */
export async function checkV2Draft(client: GraphV2Client, session: V2Session | null, draftYaml: string): Promise<{ ok: boolean; issues: Array<{ check: string; path: string; message: string }> }> {
  // A v2 session keeps its draft on the v2 checks even while the text is broken (no graph.id yet · a syntax error).
  const id = v2GraphIdOf(draftYaml) ?? session?.id ?? null;
  if (!id) return { ok: false, issues: [{ check: 'schema', path: '<root>', message: 'graph.yaml v2 가 아닙니다' }] };
  return client.checkGraphV2(id, { nextYaml: draftYaml, ...(session && session.id === id ? { baseYaml: session.baseYaml } : {}) });
}

/**
 * Coordinate saves of one canvas, one at a time and latest-wins: a drag while a save is in flight queues only its own
 * text; older queued texts are dropped, so an earlier request can never land after (and over) a newer one.
 * `onSaved` receives the answer of the last save only (an answer overtaken by a queued drag is not shown).
 */
export function createLayoutSaver(save: (session: V2Session, layoutYaml: string) => Promise<V2Session>,
  onSaved: (drawnOn: V2Session, saved: V2Session) => void, onError: (error: unknown) => void) {
  let inFlight: Promise<void> | null = null;
  let next: { session: V2Session; layoutYaml: string } | null = null;
  const pump = async (): Promise<void> => {
    while (next) {
      const job = next; next = null;
      try {
        const saved = await save(job.session, job.layoutYaml);
        // A newer drag is already queued: this answer is history — only the last save reaches the canvas.
        if (!next) onSaved(job.session, saved);
      } catch (error) { if (!next) onError(error); }
    }
    inFlight = null;
  };
  return {
    push(session: V2Session, layoutYaml: string): Promise<void> {
      next = { session, layoutYaml };
      inFlight ??= pump();
      return inFlight;
    },
  };
}

export async function historyV2(client: GraphV2Client, id: string): Promise<GraphV2HistoryRow[]> {
  return (await client.getGraphV2History(id)).rows;
}

/** Roll back to a version hash or undo a history row; the session then starts from the restored text. */
export async function rollbackV2(
  client: GraphV2Client, id: string, target: { toHash: string } | { row: number }, why = 'canvas rollback',
): Promise<V2Session> {
  const restored = await client.rollbackGraphV2(id, { ...target, why });
  return { id, baseYaml: restored.yaml, hash: restored.hash };
}

/** A dropped file → the daemon's import doors once. A graph result opens as a new, not-yet-stored session. */
export async function importDroppedFile(
  client: GraphV2Client, file: { name: string; text: string },
): Promise<{ result: GraphImportDropResponse; session: V2Session | null }> {
  const result = await client.importGraphDrop(file);
  const id = result.graphYaml ? v2GraphIdOf(result.graphYaml) : null;
  return { result, session: result.graphYaml && id ? { id, baseYaml: result.graphYaml, hash: null } : null };
}

/** The editor's [Save]/[적용] gate: a wf workflow needs a name (selected or new); a graph.yaml v2 draft names itself. */
export function canSaveDraft(state: { selectedName: string | null; creatingNew: boolean; isReadonly: boolean; pending: boolean; draftYaml: string }): boolean {
  if (state.isReadonly || state.pending) return false;
  return Boolean(state.selectedName) || state.creatingNew || v2GraphIdOf(state.draftYaml) !== null;
}

/** CANVAS-CHAT-TO-CANVAS — the chat card's «Open in Weave» (`?weaveDraft=<id>`): the kept chat draft opens as an unapplied
 *  session. Base = the stored version when the graph already exists (so [적용] is a diff against it), else the draft
 *  itself (first version · the same rule as an imported file). Nothing is applied here. */
export async function openChatDraft(
  client: GraphV2Client & { getGraphAuthorDraft?(draftId: string): Promise<{ draftId: string; request: string; draftYaml: string; screenRun?: unknown }> },
  draftId: string,
): Promise<{ draftYaml: string; request: string; session: V2Session | null; screenRun?: true } | null> {
  if (!client.getGraphAuthorDraft) return null;
  const draft = await client.getGraphAuthorDraft(draftId);
  const id = v2GraphIdOf(draft.draftYaml);
  const stored = id ? await openV2(client, id) : null;
  return { draftYaml: draft.draftYaml, request: draft.request, ...(draft.screenRun ? { screenRun: true as const } : {}), session: stored ?? (id ? { id, baseYaml: draft.draftYaml, hash: null } : null) };
}

/**
 * After a freeze was applied on the daemon: reopen the new version only when the draft has nothing unapplied —
 * otherwise keep the draft and say so (the next [적용] is then refused as stale and the person reloads on purpose).
 */
export function afterFreezeApplied(state: { draftYaml: string; session: V2Session | null }): 'reopen' | 'keep-draft' {
  return state.session && state.draftYaml !== state.session.baseYaml ? 'keep-draft' : 'reopen';
}

export type V2Issue = { check: string; path: string; message: string };

const stepAt = (issue: V2Issue) => /(?:^|[./])nodes(?:\[|\/)(\d+)/.exec(issue.path);

/** A check's finding in the person's words: the step is named by its id in the draft, never by its place in the file. */
export function plainV2Issue(issue: V2Issue, draftYaml: string, locale?: string): string {
  const at = stepAt(issue);
  // The checker writes some findings in Korean only: on another language's screen the step is named instead.
  if (issue.check !== 'owner-words' && !(at && !(locale ?? '').startsWith('ko') && /\p{Script=Hangul}/u.test(issue.message))) return issue.message;
  if (!at) return workflowText('workflow.save.part', locale, { part: issue.path.replace(/^weave\./, '') });
  let step: unknown;
  try { step = (parseYaml(draftYaml) as { nodes?: Array<{ id?: unknown }> } | null)?.nodes?.[Number(at[1])]?.id; } catch { step = undefined; }
  return workflowText(issue.check === 'owner-words' ? 'workflow.save.step' : 'workflow.save.look', locale, { step: typeof step === 'string' && step ? step : String(Number(at[1]) + 1) });
}

/** Why a save did not happen, without the request's address, status or JSON. */
export function saveRefusal(error: unknown, draftYaml: string, locale?: string): string {
  const body = (error as { body?: { issues?: unknown; error?: unknown } } | null)?.body;
  const issues = (Array.isArray(body?.issues) ? body.issues : []) as V2Issue[];
  // A step that may not be saved at all needs no second line about how it is written.
  const barred = new Set(issues.filter(issue => issue.check === 'owner-words').map(issue => stepAt(issue)?.[1]).filter(Boolean));
  if (issues.length) return [...new Set(issues.filter(issue => issue.check === 'owner-words' || !barred.has(stepAt(issue)?.[1])).map(issue => plainV2Issue(issue, draftYaml, locale)))].join('\n');
  const reason = body?.error === 'stale_base' ? workflowText('workflow.save.changed', locale)
    : status(error) === undefined && error instanceof Error && !/https?:|[{}<>]/u.test(error.message) ? error.message : workflowText('workflow.save.noAnswer', locale);
  return workflowText('workflow.save.failed', locale, { reason });
}

/** Why an undo did not happen, without the request's address, status or JSON. */
export function undoRefusal(error: unknown, locale?: string): string {
  const kind = (error as { body?: { error?: unknown } } | null)?.body?.error;
  return workflowText('workflow.undo.failed', locale, { reason: workflowText(kind === 'version_unknown' || kind === 'row_unknown' ? 'workflow.undo.gone' : 'workflow.undo.noAnswer', locale) });
}

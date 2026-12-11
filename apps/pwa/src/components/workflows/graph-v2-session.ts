// CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP (page side) — the /workflows editor's session with the daemon's v2 door
// (src/nexus/api/graphs-v2-api.ts): open the active version · [적용] a draft (base → next = one new version ⊕ a history
// row) · read the history · roll back · import a dropped file. The editor keeps one `V2Session` = the version it started
// from, so every apply sends the right base (a stale base is refused by the daemon, never overwritten).
// Pure: no React, no window — the client is passed in.
import { parse as parseYaml } from 'yaml';
import type { GraphImportDropResponse, GraphV2ApplyResponse, GraphV2Client, GraphV2HistoryRow } from '../../../../../src/nexus/api/graphs-v2-wire';

export type { GraphV2Client };


/** The version the canvas started from: its id, its text (the next apply's base) and its hash (null = not stored yet). */
export interface V2Session { id: string; baseYaml: string; hash: string | null }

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
    return { id: version.id, baseYaml: version.yaml, hash: version.hash };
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
  return { session: { id, baseYaml: draftYaml, hash: response.hash }, response };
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

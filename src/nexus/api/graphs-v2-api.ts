// CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP (daemon) — the graph.yaml v2 door the PWA canvas (Weave) talks to.
// Same route family as graphs-api (/v1/graphs/…) and the same operator gate as «run» (http-server.ts), no new server:
//   GET  /v1/graphs/v2                the stored v2 graphs   → { graphs: [{ id, hash }] }
//   GET  /v1/graphs/<id>/v2           the active v2 version  → { id, hash, yaml }        (404 = never stored)
//   GET  /v1/graphs/<id>/v2/history   apply/rollback ledger  → { id, rows }
//   POST /v1/graphs/<id>/v2/apply     { baseYaml, nextYaml, why } → applyCanvasEdit (checks → new version ⊕ row);
//                                     the first apply of a graph not yet stored seeds its base as the active version
//   POST /v1/graphs/<id>/v2/rollback  { toHash } | { row } ⊕ why → rollbackCanvas (a rollback row)
//   GET  /v1/graphs/<id>/v2/freeze/<runId>   the run-end strip, rebuilt from the run ledger (WEAVE-FREEZE-APPEND)
//   POST /v1/graphs/<id>/v2/freeze/<runId>   { choice: once | discard | freeze | apply, why?, confirm? } — the door
//                                     re-folds the run itself; [적용] needs the confirmed proposal text (operator = person)
//   POST /v1/graphs/import            { name, text } → importDrop through the real doors (src/graph-v2/import-doors.ts)
//   POST /v1/graphs/<id>/v2/check     { nextYaml, baseYaml? } → the apply checks only (schema ⊕ lowering) — nothing stored
//   POST /v1/graphs/<id>/v2/layout    { layout: <graph-layout/v1 text> | null, hash } → the coordinate sidecar beside the stored
//                                     versions (WORKFLOW-CANVAS §5-2: coordinates only, never a new version); GET …/v2 returns it
// The engines are src/graph-v2/author/apply-history.ts (#45359) and src/graph-v2/import-drop.ts (#45374): this file only
// parses requests and maps verdicts to HTTP. The dropped file text is never stored or echoed back.
import { isDesktopWeaveRoute } from '../../boot/desktop-weave-routes.js';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { graphLayoutRef, parseGraphLayoutYaml, stringifyGraphLayoutYaml } from '../../graph-v2/layout-file.js';
import { listActiveGraphVersions, loadGraphPublishPolicy } from '../../graph-runner/graph-publish.js';
import { recordOwnerSave } from '../../graph-runner/owner-saves.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { debug } from '../../debug/log.js';
import {
  DEFAULT_APPLY_CHECKS,
  diffGraphV2,
  applyCanvasEdit,
  pinActiveGraph,
  observeCanvasRoundTrip,
  readCanvasApplyHistory,
  rollbackCanvas,
  seedCanvasGraph,
  type ApplyCheck,
  type ApplyHistoryOptions,
} from '../../graph-v2/author/apply-history.js';
import { importDrop, type ImportDoors } from '../../graph-v2/import-drop.js';
import { serverImportDoors } from '../../graph-v2/import-doors.js';
import { freezeDoor, type FreezeDoorChoice, type FreezeDoorResult } from '../../graph-v2/author/weave-freeze-door.js';
import { jsonResponse } from './json-response.js';

export interface GraphsV2ApiDeps extends ApplyHistoryOptions {
  readonly importDoors?: ImportDoors;
  /** Run ledger directory for the freeze door (default: this state root's). */
  readonly ledgerDir?: string;
  /** The apply gate of this caller (default: DEFAULT_APPLY_CHECKS). */
  readonly checks?: readonly ApplyCheck[];
  /** The caller is this PC's own Elanous window, not the operator (WEAVE-OWNER-WINDOW). */
  readonly ownWindow?: boolean;
}

const ID = '([A-Za-z0-9][A-Za-z0-9._-]*)';
const V2_READ = new RegExp(`^/v1/graphs/${ID}/v2$`);
const V2_HISTORY = new RegExp(`^/v1/graphs/${ID}/v2/history$`);
const V2_APPLY = new RegExp(`^/v1/graphs/${ID}/v2/apply$`);
const V2_ROLLBACK = new RegExp(`^/v1/graphs/${ID}/v2/rollback$`);
const FREEZE = new RegExp(`^/v1/graphs/${ID}/v2/freeze/${ID}$`);
const IMPORT = '/v1/graphs/import';
const LIST = '/v1/graphs/v2';
const V2_CHECK = new RegExp(`^/v1/graphs/${ID}/v2/check$`);
const V2_LAYOUT = new RegExp(`^/v1/graphs/${ID}/v2/layout$`);

/** True when the path belongs to this door (the caller applies the operator gate first). */
export function isGraphsV2Route(pathname: string): boolean {
  return pathname === IMPORT || pathname === LIST || FREEZE.test(pathname) || V2_READ.test(pathname) || V2_HISTORY.test(pathname) || V2_APPLY.test(pathname) || V2_ROLLBACK.test(pathname)
    || V2_CHECK.test(pathname) || V2_LAYOUT.test(pathname);
}

async function body(req: Request): Promise<Record<string, unknown> | Response> {
  const text = await req.text();
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : jsonResponse({ error: 'invalid-json' }, 400);
  } catch { return jsonResponse({ error: 'invalid-json' }, 400); }
}

function graphIdOf(yaml: string): string | null {
  try {
    const doc = parseYaml(yaml) as { graph?: { id?: unknown } } | null;
    return typeof doc?.graph?.id === 'string' ? doc.graph.id : null;
  } catch { return null; }
}

function why(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 500) : fallback;
}

const BY = 'canvas';
/** The version that is active now was saved by this door. */
const savedHere = (id: string, deps: GraphsV2ApiDeps): void => { const now = pinActiveGraph(id, deps); if (now) recordOwnerSave(now.snapshotPath, now.yaml); };
/** The freeze door is operator-gated (http-server): the one acting is the person at the console. */
const FREEZE_BY = 'operator';

function freezeResponse(result: FreezeDoorResult): Response {
  if (result.ok) return jsonResponse(result);
  const status = result.error === 'run_not_found' || result.error === 'graph_not_stored' ? 404
    : result.error === 'confirm_required' || result.error === 'run_of_other_graph' || result.error === 'run_graph_unknown' ? 400
      : result.error === 'run_in_progress' ? 409
      : result.error === 'person_only' ? 403 : result.error === 'not_applicable' ? 422 : 500;
  return jsonResponse(result, status);
}

function layoutPath(id: string, deps: GraphsV2ApiDeps): string {
  const policy = deps.policy ?? loadGraphPublishPolicy();
  return join(deps.root ?? effectiveInstanceRoot(), policy.ledgerSubdir, 'layouts', `${id}.layout.yaml`);
}

/** A stored sidecar, or undefined (absent · unreadable — the canvas then auto-places). */
function readLayout(id: string, deps: GraphsV2ApiDeps): string | undefined {
  try { const path = layoutPath(id, deps); return existsSync(path) ? readFileSync(path, 'utf8') : undefined; } catch { return undefined; }
}

/** graph-layout/v1 — the one reader (src/graph-v2/layout-file.ts): coordinates and visual grouping only. */
function checkLayout(text: string): string | null {
  try { parseGraphLayoutYaml(text); return null; } catch (error) { return error instanceof Error ? error.message : String(error); }
}

/** Active versions whose stored snapshot is graph.yaml v2 (release graphs and other v1 publishes stay out). */
function storedV2Graphs(deps: GraphsV2ApiDeps): Array<{ id: string; hash: string }> {
  const graphs: Array<{ id: string; hash: string }> = [];
  for (const [id, record] of Object.entries(listActiveGraphVersions(deps.root, deps.policy))) {
    try {
      const head = readFileSync(record.snapshotPath, 'utf8');
      if ((parseYaml(head) as { apiVersion?: unknown } | null)?.apiVersion === 'elanous.dev/graph/v2') graphs.push({ id, hash: record.activeVersion });
    } catch { /* a missing or unreadable snapshot is not offered */ }
  }
  return graphs.sort((a, b) => a.id.localeCompare(b.id));
}

export async function handleGraphsV2(method: string, pathname: string, req: Request, deps: GraphsV2ApiDeps = {}): Promise<Response> {
  if (pathname === LIST) {
    if (method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    return jsonResponse({ graphs: storedV2Graphs(deps) });
  }
  const read = V2_READ.exec(pathname);
  if (read) {
    if (method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    const pinned = pinActiveGraph(read[1]!, deps);
    if (!pinned) return jsonResponse({ error: 'not-found', id: read[1] }, 404);
    observeCanvasRoundTrip(pinned.graphId, pinned.yaml);
    const layout = readLayout(pinned.graphId, deps);
    return jsonResponse({ id: pinned.graphId, hash: pinned.hash, yaml: pinned.yaml, ...(layout === undefined ? {} : { layout }) });
  }
  const freeze = FREEZE.exec(pathname);
  if (freeze) {
    const [, graphId, runId] = freeze as unknown as [string, string, string];
    if (method === 'GET') return freezeResponse(freezeDoor({ graphId, runId, choice: 'strip', by: BY }, deps));
    if (method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
    const parsed = await body(req);
    if (parsed instanceof Response) return parsed;
    const choice = parsed.choice;
    if (choice !== 'once' && choice !== 'discard' && choice !== 'freeze' && choice !== 'apply') return jsonResponse({ error: 'choice must be once · discard · freeze · apply' }, 400);
    const result = freezeDoor({ graphId, runId, choice: choice as FreezeDoorChoice, by: FREEZE_BY,
      ...(typeof parsed.why === 'string' ? { why: why(parsed.why, '') } : {}),
      ...(typeof parsed.confirm === 'string' ? { confirm: parsed.confirm } : {}) }, deps);
    debug.log('nexus.graphs-v2', 'freeze', { graphId, runId, choice, ok: result.ok, ...(result.ok ? {} : { error: result.error }) });
    return freezeResponse(result);
  }
  const history = V2_HISTORY.exec(pathname);
  if (history) {
    if (method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    // WEAVE-UNDO-SAYS — the page offers «undo» only where this caller's undo door is open (this PC's own window has its own list of doors).
    const undo = deps.ownWindow !== true || isDesktopWeaveRoute('POST', `/v1/graphs/${history[1]}/v2/rollback`);
    return jsonResponse({ id: history[1], rows: readCanvasApplyHistory(history[1]!, deps), undo });
  }
  if (method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
  const parsed = await body(req);
  if (parsed instanceof Response) return parsed;

  const check = V2_CHECK.exec(pathname);
  if (check) {
    const { nextYaml } = parsed;
    if (typeof nextYaml !== 'string') return jsonResponse({ error: 'nextYaml is required' }, 400);
    const baseYaml = typeof parsed.baseYaml === 'string' ? parsed.baseYaml : nextYaml;
    let diff;
    try { diff = diffGraphV2(parseYaml(baseYaml), parseYaml(nextYaml)); }
    catch (error) { return jsonResponse({ ok: false, issues: [{ check: 'yaml', path: '<root>', message: error instanceof Error ? error.message : String(error) }] }); }
    const issues = (deps.checks ?? DEFAULT_APPLY_CHECKS).flatMap((c) => c.run({ graphId: check[1]!, baseYaml, nextYaml, diff }));
    return jsonResponse({ ok: issues.length === 0, issues });
  }
  const layout = V2_LAYOUT.exec(pathname);
  if (layout) {
    const id = layout[1]!;
    const pinned = pinActiveGraph(id, deps);
    if (!pinned) return jsonResponse({ error: 'not-found', id }, 404);
    const path = layoutPath(id, deps);
    // Write or delete, the client names the version it drew on — a stale session neither binds nor removes coordinates.
    if (typeof parsed.hash !== 'string' || parsed.hash !== pinned.hash) return jsonResponse({ error: 'stale_base', detail: `layout drawn on ${String(parsed.hash)} · active ${pinned.hash} — reopen the canvas` }, 409);
    if (parsed.layout === null) { rmSync(path, { force: true }); return jsonResponse({ ok: true, id, layout: null }); }
    if (typeof parsed.layout !== 'string') return jsonResponse({ error: 'layout must be a graph-layout/v1 text or null' }, 400);
    const problem = checkLayout(parsed.layout);
    if (problem) return jsonResponse({ error: 'invalid-layout', reason: problem }, 422);
    // Bound to the version it was drawn on (`<id>@<hash 12>`); the graph version itself never moves.
    const doc = parseGraphLayoutYaml(parsed.layout);
    const text = stringifyGraphLayoutYaml({ ...doc, graph: graphLayoutRef(id, pinned.hash) }, Object.keys(doc.nodes));
    mkdirSync(join(path, '..'), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    try { writeFileSync(temp, text); renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
    debug.log('nexus.graphs-v2', 'layout', { id, hash: pinned.hash, nodes: Object.keys(doc.nodes).length });
    return jsonResponse({ ok: true, id, hash: pinned.hash, layout: text });
  }
  const apply = V2_APPLY.exec(pathname);
  if (apply) {
    const id = apply[1]!;
    const { baseYaml, nextYaml } = parsed;
    if (typeof baseYaml !== 'string' || typeof nextYaml !== 'string') return jsonResponse({ error: 'baseYaml and nextYaml are required' }, 400);
    if (graphIdOf(nextYaml) !== id) return jsonResponse({ error: 'graph_id_mismatch', detail: `path ${id} ≠ graph.id ${graphIdOf(nextYaml) ?? '?'}` }, 400);
    const reason = why(parsed.why, 'canvas edit');
    const result = applyCanvasEdit({ baseYaml, nextYaml, by: BY, why: reason }, deps);
    if (result.ok && !result.changed && !pinActiveGraph(id, deps)) {
      // Nothing to diff yet, but the graph is not stored: the first [적용] of an import or a file makes it the active version.
      const seeded = seedCanvasGraph(nextYaml, { by: BY, why: reason }, deps);
      debug.log('nexus.graphs-v2', 'seed', { id, ok: seeded.ok });
      if (!seeded.ok) return jsonResponse(seeded, seeded.error === 'checks_failed' ? 422 : 500);
      savedHere(id, deps);
      return jsonResponse({ ok: true, changed: false, seeded: seeded.seeded, hash: seeded.hash });
    }
    debug.log('nexus.graphs-v2', 'apply', { id, ok: result.ok, ...(result.ok ? { changed: result.changed, hash: result.hash } : { error: result.error }) });
    if (result.ok) { savedHere(id, deps); return jsonResponse(result); }
    const status = result.error === 'checks_failed' ? 422 : result.error === 'stale_base' ? 409 : result.error === 'graph_id_mismatch' ? 400 : 500;
    return jsonResponse(result, status);
  }

  const rollback = V2_ROLLBACK.exec(pathname);
  if (rollback) {
    const id = rollback[1]!;
    const target = typeof parsed.toHash === 'string' && parsed.toHash ? parsed.toHash
      : Number.isSafeInteger(parsed.row) ? { row: parsed.row as number } : null;
    if (target === null) return jsonResponse({ error: 'toHash or row is required' }, 400);
    const result = rollbackCanvas(id, target, { by: BY, why: why(parsed.why, 'canvas rollback') }, deps);
    debug.log('nexus.graphs-v2', 'rollback', { id, ok: result.ok, ...(result.ok ? { hash: result.hash } : { error: result.error }) });
    if (result.ok) { savedHere(id, deps); return jsonResponse(result); }
    return jsonResponse(result, result.error === 'store_failed' ? 500 : result.error === 'checks_failed' ? 422 : 404);
  }

  if (pathname === IMPORT) {
    const { name, text } = parsed;
    if (typeof name !== 'string' || !name.trim() || typeof text !== 'string') return jsonResponse({ error: 'name and text are required' }, 400);
    const result = importDrop({ name: name.trim(), text }, deps.importDoors ?? serverImportDoors());
    debug.log('nexus.graphs-v2', 'import', { format: result.format, graph: result.graphYaml !== null, manual: result.report.manual.length, rejected: result.report.rejected !== null });
    return jsonResponse(result);
  }
  return jsonResponse({ error: 'not-found' }, 404);
}

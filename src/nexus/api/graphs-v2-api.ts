// CANVAS-EDIT-DIFF ⊕ CANVAS-IMPORT-DROP (daemon) — the graph.yaml v2 door the PWA canvas (Weave) talks to.
// Same route family as graphs-api (/v1/graphs/…) and the same operator gate as «run» (http-server.ts), no new server:
//   GET  /v1/graphs/v2                the stored v2 graphs   → { graphs: [{ id, hash }] }
//   GET  /v1/graphs/<id>/v2           the active v2 version  → { id, hash, yaml }        (404 = never stored)
//   GET  /v1/graphs/<id>/v2/history   apply/rollback ledger  → { id, rows }
//   POST /v1/graphs/<id>/v2/apply     { baseYaml, nextYaml, why } → applyCanvasEdit (checks → new version ⊕ row);
//                                     the first apply of a graph not yet stored seeds its base as the active version
//   POST /v1/graphs/<id>/v2/rollback  { toHash } | { row } ⊕ why → rollbackCanvas (a rollback row)
//   POST /v1/graphs/import            { name, text } → importDrop through the real doors (src/graph-v2/import-doors.ts)
// The engines are src/graph-v2/author/apply-history.ts (#45359) and src/graph-v2/import-drop.ts (#45374): this file only
// parses requests and maps verdicts to HTTP. The dropped file text is never stored or echoed back.
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { listActiveGraphVersions } from '../../graph-runner/graph-publish.js';
import { debug } from '../../debug/log.js';
import {
  applyCanvasEdit,
  pinActiveGraph,
  readCanvasApplyHistory,
  rollbackCanvas,
  seedCanvasGraph,
  type ApplyHistoryOptions,
} from '../../graph-v2/author/apply-history.js';
import { importDrop, type ImportDoors } from '../../graph-v2/import-drop.js';
import { serverImportDoors } from '../../graph-v2/import-doors.js';
import { jsonResponse } from './json-response.js';

export interface GraphsV2ApiDeps extends ApplyHistoryOptions {
  readonly importDoors?: ImportDoors;
}

const ID = '([A-Za-z0-9][A-Za-z0-9._-]*)';
const V2_READ = new RegExp(`^/v1/graphs/${ID}/v2$`);
const V2_HISTORY = new RegExp(`^/v1/graphs/${ID}/v2/history$`);
const V2_APPLY = new RegExp(`^/v1/graphs/${ID}/v2/apply$`);
const V2_ROLLBACK = new RegExp(`^/v1/graphs/${ID}/v2/rollback$`);
const IMPORT = '/v1/graphs/import';
const LIST = '/v1/graphs/v2';

/** True when the path belongs to this door (the caller applies the operator gate first). */
export function isGraphsV2Route(pathname: string): boolean {
  return pathname === IMPORT || pathname === LIST || V2_READ.test(pathname) || V2_HISTORY.test(pathname) || V2_APPLY.test(pathname) || V2_ROLLBACK.test(pathname);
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
    return pinned ? jsonResponse({ id: pinned.graphId, hash: pinned.hash, yaml: pinned.yaml }) : jsonResponse({ error: 'not-found', id: read[1] }, 404);
  }
  const history = V2_HISTORY.exec(pathname);
  if (history) {
    if (method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    return jsonResponse({ id: history[1], rows: readCanvasApplyHistory(history[1]!, deps) });
  }
  if (method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
  const parsed = await body(req);
  if (parsed instanceof Response) return parsed;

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
      return jsonResponse({ ok: true, changed: false, seeded: seeded.seeded, hash: seeded.hash });
    }
    debug.log('nexus.graphs-v2', 'apply', { id, ok: result.ok, ...(result.ok ? { changed: result.changed, hash: result.hash } : { error: result.error }) });
    if (result.ok) return jsonResponse(result);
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
    if (result.ok) return jsonResponse(result);
    return jsonResponse(result, result.error === 'store_failed' ? 500 : 404);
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

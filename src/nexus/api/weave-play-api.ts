// WEAVE-PLAY-CORE (daemon door) · 내부 문서 `WEAVE-PLAY` — the canvas's ▶ Play, assumption sets and past Plays.
// Routes (weave-play-wire.ts `WEAVE_PLAY_ROUTES` · the same operator gate as the v2 canvas door in http-server.ts):
//   POST /v1/graphs/<id>/play               PlayRequest → PlayResponse (draft yaml or the stored active version · sim only)
//   GET  /v1/graphs/<id>/play/assumptions   → simkit-assumptions@1 doc (one built-in set when none is stored)
//   PUT  /v1/graphs/<id>/play/assumptions   doc → { ok: true } (validated · stored beside the graph store, never in the graph)
//   GET  /v1/graphs/<id>/play/<playId>      → PlayResponse (a past Play — replay / partial-play source)
// The engines are src/graph-v2/play/** ⊕ src/ux-sim/simkit/assumptions.ts: this file parses requests and maps verdicts to HTTP.
// The stored graph is only read (pinActiveGraph); a Play never writes it.
import { compareAv, type AvPorts } from '../../graph-v2/play/av-compare.js';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../../debug/log.js';
import { pinActiveGraph } from '../../graph-v2/author/apply-history.js';
import { readWeaveDraft } from '../../graph-v2/author/chat-weave.js';
import { readEdgeFailure, runEdgeScenarios } from '../../graph-v2/play/edges.js';
import { comparePlayWeaves, playDir, playWeave, readPlay } from '../../graph-v2/play/play.js';
import { loadWeavePlayPolicy, type WeavePlayPolicy } from '../../graph-v2/play/policy.js';
import { parseScreenRecordings, type ScreenRecording } from '../../graph-v2/play/screen-recording.js';
import { getActiveGraphVersion, loadGraphPublishPolicy, type GraphPublishPolicy } from '../../graph-runner/graph-publish.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { recordLedgerWeaveResult } from '../../rtcu/screen-ledger-weave.js';
import { emptyAssumptions, mergeAssumptions, parseAssumptions, pickSet, stringifyAssumptions, validateAssumptions } from '../../ux-sim/simkit/assumptions.js';
import { jsonResponse } from './json-response.js';
import type { EdgeReport, PlayAssumptionsDoc, PlayRequest, PlayResponse } from './weave-play-wire.js';

export interface WeavePlayApiDeps {
  readonly root?: string;
  readonly av?: AvPorts;
  readonly publishPolicy?: GraphPublishPolicy;
  readonly policy?: WeavePlayPolicy;
}

const ID = '([A-Za-z0-9][A-Za-z0-9._-]*)';
const PLAY = new RegExp(`^/v1/graphs/${ID}/play$`);
const ASSUMPTIONS = new RegExp(`^/v1/graphs/${ID}/play/assumptions$`);
const PAST = new RegExp(`^/v1/graphs/${ID}/play/([A-Za-z0-9][A-Za-z0-9._-]{0,127})$`);

/** True when the path belongs to this door (the caller applies the operator gate first). */
export function isWeavePlayRoute(pathname: string): boolean {
  return PLAY.test(pathname) || ASSUMPTIONS.test(pathname) || PAST.test(pathname);
}

/** `<graph>.play.yaml` beside the graph store (`<root>/<ledger_subdir>/play/<id>.play.yaml`). */
export function assumptionsPath(graphId: string, deps: WeavePlayApiDeps = {}): string {
  const publish = deps.publishPolicy ?? loadGraphPublishPolicy();
  return join(deps.root ?? effectiveInstanceRoot(), publish.ledgerSubdir, 'play', `${graphId}.play.yaml`);
}

export function readStoredAssumptions(graphId: string, deps: WeavePlayApiDeps = {}): PlayAssumptionsDoc | undefined {
  const file = assumptionsPath(graphId, deps);
  return existsSync(file) ? parseAssumptions(readFileSync(file, 'utf8')) : undefined;
}

/** The graph's stored IR recipes sidecar, if any: beside its active snapshot, else `<store>/play/<id>.recipes.yaml`. */
export function readStoredRecipes(graphId: string, deps: WeavePlayApiDeps = {}): string | undefined {
  const root = deps.root ?? effectiveInstanceRoot();
  const pinned = pinActiveGraph(graphId, { root, ...(deps.publishPolicy ? { policy: deps.publishPolicy } : {}) });
  for (const file of [pinned ? join(dirname(pinned.snapshotPath), 'recipes.yaml') : undefined, join(dirname(assumptionsPath(graphId, { ...deps, root })), `${graphId}.recipes.yaml`)]) {
    if (file && existsSync(file)) return readFileSync(file, 'utf8');
  }
  return undefined;
}

/** RTCU-WEAVE-PLAY-NODE — recorded screen brains for the graph's `computer-use.run@1` nodes: `<store>/play/<id>.screen.json`. */
export function readStoredScreenRecordings(graphId: string, deps: WeavePlayApiDeps = {}): ScreenRecording[] | undefined {
  const file = join(dirname(assumptionsPath(graphId, deps)), `${graphId}.screen.json`);
  return existsSync(file) ? parseScreenRecordings(readFileSync(file, 'utf8')) : undefined;
}

async function body(req: Request): Promise<Record<string, unknown> | Response> {
  try {
    const value: unknown = JSON.parse(await req.text());
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : jsonResponse({ ok: false, error: 'invalid-json' }, 400);
  } catch { return jsonResponse({ ok: false, error: 'invalid-json' }, 400); }
}

export function weavePlayGraphId(yaml: string): string | null {
  // A weave (v2 · graph.id) or a harness IR graph (graph_id) — the canvas may hold either.
  try { const doc = parseYaml(yaml) as { graph?: { id?: unknown }; graph_id?: unknown } | null;
    return typeof doc?.graph?.id === 'string' ? doc.graph.id : typeof doc?.graph_id === 'string' ? doc.graph_id : null; }
  catch { return null; }
}

function refusalStatus(error: string): number {
  if (/^(play-not-found|not-found)/.test(error)) return 404;
  if (/^(play-failed|play-threw)/.test(error)) return 500;
  return 400;
}

export async function handleWeavePlay(method: string, pathname: string, req: Request, deps: WeavePlayApiDeps = {}): Promise<Response> {
  const root = deps.root ?? effectiveInstanceRoot();
  const policy = deps.policy ?? loadWeavePlayPolicy();

  if (PAST.exec(pathname)?.[2] === 'compare') {
    if (method !== 'POST') return jsonResponse({ ok: false, error: 'method-not-allowed' }, 405);
    const parsed = await body(req);
    if (parsed instanceof Response) return parsed;
    const id = PAST.exec(pathname)![1]!;
    const sides = [parsed.a, parsed.b];
    const resolved: { yaml: string; set: import('./weave-play-wire.js').PlayAssumptionSet; recipes?: string }[] = [];
    for (const side of sides) {
      if (!side || typeof side !== 'object' || Array.isArray(side)) return jsonResponse({ ok: false, error: 'invalid-side' }, 400);
      const item = side as Record<string, unknown>;
      if ((item.yaml === undefined) === (item.version === undefined)) return jsonResponse({ ok: false, error: 'select-yaml-or-version' }, 400);
      let yaml: string;
      if (item.version !== undefined) {
        if (typeof item.version !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(item.version)) return jsonResponse({ ok: false, error: 'invalid-version' }, 400);
        try {
          const record = getActiveGraphVersion(id, root, deps.publishPolicy);
          const version = item.version === 'active' ? record?.activeVersion : item.version;
          const snapshot = version && record && Object.hasOwn(record.versions, version) ? record.versions[version] : undefined;
          if (!snapshot) return jsonResponse({ ok: false, error: 'version-not-found' }, 404);
          yaml = readFileSync(snapshot.snapshotPath, 'utf8');
        } catch { return jsonResponse({ ok: false, error: 'version-read-failed' }, 500); }
      } else {
        if (typeof item.yaml !== 'string') return jsonResponse({ ok: false, error: 'invalid-yaml' }, 400);
        yaml = item.yaml;
      }
      if (weavePlayGraphId(yaml) !== id) return jsonResponse({ ok: false, error: 'graph_id_mismatch' }, 400);
      const valid = validateAssumptions({ apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: id, sets: [item.set] });
      if (!valid.ok) return jsonResponse({ ok: false, error: 'assumptions-invalid', lines: valid.errors }, 422);
      if (item.recipes !== undefined && typeof item.recipes !== 'string') return jsonResponse({ ok: false, error: 'invalid-recipes' }, 400);
      resolved.push({ yaml, set: valid.doc.sets[0]!, ...(typeof item.recipes === 'string' ? { recipes: item.recipes } : {}) });
    }
    if (!Array.isArray(parsed.seeds) || !parsed.seeds.every(seed => typeof seed === 'number') || typeof parsed.edgeCount !== 'number')
      return jsonResponse({ ok: false, error: 'invalid-comparison-options' }, 400);
    try {
      const result = await comparePlayWeaves({ root, a: resolved[0]!, b: resolved[1]!, seeds: parsed.seeds, edgeCount: parsed.edgeCount });
      return jsonResponse({ ok: true, result });
    } catch (error) { return jsonResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }, 400); }
  }

  if (PAST.exec(pathname)?.[2] === 'compare-ab') {
    if (method !== 'POST') return jsonResponse({ ok: false, error: 'method-not-allowed' }, 405);
    const parsed = await body(req);
    if (parsed instanceof Response) return parsed;
    const id = PAST.exec(pathname)![1]!;
    const validation = validateAssumptions(parsed.assumptions);
    if (!validation.ok || validation.doc.graph !== id || typeof parsed.yaml !== 'string' || weavePlayGraphId(parsed.yaml) !== id ||
      !Array.isArray(parsed.sets) || parsed.sets.length !== 2 || parsed.sets.some(name => typeof name !== 'string') || parsed.sets[0] === parsed.sets[1] ||
      !Array.isArray(parsed.seeds) || parsed.seeds.length !== 1 || !Number.isSafeInteger(parsed.seeds[0]) || parsed.seeds[0] < 0 ||
      !Number.isSafeInteger(parsed.edgeCount) || (parsed.edgeCount as number) < 0 || (parsed.edgeCount as number) > policy.edges.maxCount)
      return jsonResponse({ ok: false, error: 'invalid A/B request' }, 400);
    const [a, b] = parsed.sets.map(name => validation.doc.sets.find(set => set.name === name));
    if (!a || !b) return jsonResponse({ ok: false, error: 'A/B set not found' }, 400);
    try {
      const recipes = readStoredRecipes(id, { ...deps, root });
      const side = (set: typeof a) => ({ yaml: parsed.yaml as string, set, ...(recipes !== undefined ? { recipes } : {}) });
      const receipt = await comparePlayWeaves({ root, a: side(a), b: side(b), seeds: parsed.seeds as number[], edgeCount: parsed.edgeCount as number });
      return jsonResponse({ ok: true, receipt });
    } catch (error) { return jsonResponse({ ok: false, error: error instanceof Error ? error.message : 'A/B failed' }, 400); }
  }

  if (PAST.exec(pathname)?.[2] === 'compare-av') {
    if (method !== 'POST') return jsonResponse({ ok: false, error: 'method-not-allowed' }, 405);
    const parsed = await body(req);
    if (parsed instanceof Response) return parsed;
    const card = await compareAv(parsed, deps.av);
    debug.log('nexus.weave-play', 'av-comparison', { graph: PAST.exec(pathname)![1], ...card });
    return jsonResponse({ ok: card.status === 'judged', card });
  }

  const assumptions = ASSUMPTIONS.exec(pathname);
  if (assumptions) {
    const id = assumptions[1]!;
    if (method === 'GET') {
      try { return jsonResponse(readStoredAssumptions(id, { ...deps, root }) ?? emptyAssumptions(id, policy.sim.defaultSet)); }
      catch (error) { return jsonResponse({ ok: false, error: 'stored-assumptions-invalid', lines: [error instanceof Error ? error.message : String(error)] }, 500); }
    }
    if (method !== 'PUT') return jsonResponse({ ok: false, error: 'method-not-allowed' }, 405);
    const parsed = await body(req);
    if (parsed instanceof Response) return parsed;
    const verdict = validateAssumptions(parsed);
    if (!verdict.ok) return jsonResponse({ ok: false, error: 'assumptions-invalid', lines: verdict.errors }, 422);
    if (verdict.doc.graph !== id) return jsonResponse({ ok: false, error: 'graph_id_mismatch', lines: [`path ${id} ≠ doc.graph ${verdict.doc.graph}`] }, 400);
    const file = assumptionsPath(id, { ...deps, root });
    mkdirSync(join(file, '..'), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, stringifyAssumptions(verdict.doc));
    renameSync(tmp, file);
    debug.log('nexus.weave-play', 'assumptions-put', { id, sets: verdict.doc.sets.length });
    return jsonResponse({ ok: true });
  }

  const play = PLAY.exec(pathname);
  if (play) {
    if (method !== 'POST') return jsonResponse({ ok: false, error: 'method-not-allowed' }, 405);
    const id = play[1]!;
    const parsed = await body(req);
    if (parsed instanceof Response) return parsed;
    const ask = parsed as PlayRequest;
    let yaml: string;
    if (typeof ask.yaml === 'string') {
      if (weavePlayGraphId(ask.yaml) !== id) return jsonResponse({ ok: false, error: 'graph_id_mismatch', lines: [`path ${id} ≠ graph.id ${weavePlayGraphId(ask.yaml) ?? '?'}`] } satisfies PlayResponse, 400);
      yaml = ask.yaml;
    } else {
      const pinned = pinActiveGraph(id, { root, ...(deps.publishPolicy ? { policy: deps.publishPolicy } : {}) });
      if (!pinned) return jsonResponse({ ok: false, error: `not-found: ${id} has no stored version — send yaml` } satisfies PlayResponse, 404);
      yaml = pinned.yaml;
    }
    if (ask.assumptions !== undefined) {
      const verdict = validateAssumptions(ask.assumptions);
      if (!verdict.ok) return jsonResponse({ ok: false, error: 'assumptions-invalid', lines: verdict.errors } satisfies PlayResponse, 422);
    }
    if (ask.edges !== undefined && (!ask.edges || typeof ask.edges !== 'object' || Array.isArray(ask.edges) || !Number.isSafeInteger(ask.edges.count) || ask.edges.count < 1 || ask.edges.count > policy.edges.maxCount || !Number.isSafeInteger(ask.edges.seed) || ask.edges.seed < 0))
      return jsonResponse({ ok: false, error: `edge-count-over-cap: count must be 1..${policy.edges.maxCount} and seed ≥ 0` } satisfies PlayResponse, 400);
    let stored: PlayAssumptionsDoc | undefined;
    try { stored = readStoredAssumptions(id, { ...deps, root }); }
    catch (error) { return jsonResponse({ ok: false, error: 'stored-assumptions-invalid', lines: [error instanceof Error ? error.message : String(error)] } satisfies PlayResponse, 500); }
    const recipes = readStoredRecipes(id, { ...deps, root });
    let screenRecordings: ScreenRecording[] | undefined;
    let screenPreview: ScreenRecording | undefined;
    try {
      if (ask.weaveDraftId !== undefined) {
        if (typeof ask.weaveDraftId !== 'string') return jsonResponse({ ok: false, error: 'invalid-draft' }, 400);
        const draft = readWeaveDraft(ask.weaveDraftId, root);
        const ref = draft?.screenRun;
        if (!draft || weavePlayGraphId(draft.draftYaml) !== id)
          return jsonResponse({ ok: false, error: 'screen-draft-unavailable' }, 404);
        if (ref) {
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ref.run) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ref.graph))
            return jsonResponse({ ok: false, error: 'screen-draft-unavailable' }, 404);
          const file = join(root, 'rtcu', 'recordings', `${ref.run}.json`);
          if (existsSync(file)) {
            const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
            screenRecordings = parseScreenRecordings(JSON.stringify(Array.isArray(raw) ? raw : [raw])).filter(r => r.id === ref.run);
        } else screenRecordings = readStoredScreenRecordings(ref.graph, { ...deps, root })?.filter(r => r.id === ref.run);
        if (!screenRecordings?.length) return jsonResponse({ ok: false, error: 'There is no recording for this run. Record the screen task in the app browser, then open it as a weave again.' }, 404);
        screenPreview = screenRecordings[0];
        } else screenRecordings = readStoredScreenRecordings(id, { ...deps, root });
      } else screenRecordings = readStoredScreenRecordings(id, { ...deps, root });
    } catch (error) { return jsonResponse({ ok: false, error: 'screen-recordings-invalid', lines: [error instanceof Error ? error.message : String(error)] } satisfies PlayResponse, 500); }
    const cassettePath = join(dirname(assumptionsPath(id, { ...deps, root })), `${id}.llm.json`);
    const out = await playWeave({ yaml, root, policy, by: 'canvas', cassettePath, ...(recipes !== undefined ? { recipes } : {}),
      ...(screenRecordings ? { screenRecordings } : {}), ...(screenPreview ? { screenPreview } : {}),
      ...(ask.universe !== undefined ? { universe: ask.universe } : {}),
      ...(ask.chaosCards !== undefined ? { chaosCards: ask.chaosCards } : {}),
      ...(ask.set !== undefined ? { set: ask.set } : {}),
      ...(stored ? { stored } : {}), ...(ask.assumptions ? { assumptions: ask.assumptions } : {}),
      ...(ask.from !== undefined ? { from: ask.from } : {}), ...(ask.recordedPlayId !== undefined ? { recordedPlayId: ask.recordedPlayId } : {}),
      ...(ask.stopBefore !== undefined ? { stopBefore: ask.stopBefore } : {}),
      ...(ask.continuePlayId !== undefined ? { continuePlayId: ask.continuePlayId } : {}),
      ...(ask.override !== undefined ? { override: ask.override } : {}) });
    debug.log('nexus.weave-play', 'play', { id, ok: out.ok, ...(out.ok ? { status: out.play.status, playId: out.play.playId } : { error: out.error }) });
    if (!out.ok) return jsonResponse({ ok: false, error: out.error, ...(out.lines ? { lines: out.lines } : {}) } satisfies PlayResponse, refusalStatus(out.error));
    // A continued Play reuses its id. Continuing without a new edge run must not leave the previous
    // edges.json for GET to pair with the updated Play. A report that cannot be removed stays an error.
    if (!ask.edges) {
      if (ask.continuePlayId !== undefined) {
        const stale = join(playDir(root, out.play.playId), 'edges.json');
        try { if (existsSync(stale)) unlinkSync(stale); }
        catch { return jsonResponse({ ok: false, error: 'edge-report-stale' } satisfies PlayResponse, 500); }
      }
      return jsonResponse({ ok: true, play: out.play, liveFirstFiringWindow: policy.liveFirstFiringWindow } satisfies PlayResponse);
    }
    const set = pickSet(mergeAssumptions(stored, ask.assumptions), ask.set, policy.sim.defaultSet);
    const edges = await runEdgeScenarios({ yaml, root, set, count: ask.edges.count, seed: ask.edges.seed, policy, batch: out.play.playId.replace(/^play-/, ''),
      ...(recipes !== undefined ? { recipes } : {}), ...(screenRecordings ? { screenRecordings } : {}) });
    writeFileSync(join(playDir(root, out.play.playId), 'edges.json'), JSON.stringify(edges));
    debug.log('nexus.weave-play', 'edge-report', { id, playId: out.play.playId,
      completed: edges.robustness?.completed, count: edges.count, repairs: edges.repairs?.length });
    if (typeof ask.weaveDraftId === 'string' && edges.robustness) {
      const draft = readWeaveDraft(ask.weaveDraftId, root);
      const ref = draft?.screenRun;
      if (draft && ref?.graph === 'browser-recipe' && typeof ref.ledgerDir === 'string' && draft.draftYaml === yaml) {
        recordLedgerWeaveResult(ref.ledgerDir, ref.run, yaml, { completed: edges.robustness.completed,
          total: edges.robustness.total, playIds: edges.rows.map(row => row.playId) });
      }
    }
    return jsonResponse({ ok: true, play: out.play, edges, liveFirstFiringWindow: policy.liveFirstFiringWindow } satisfies PlayResponse);
  }

  const past = PAST.exec(pathname);
  if (past) {
    if (method !== 'GET') return jsonResponse({ ok: false, error: 'method-not-allowed' }, 405);
    const result = readPlay(root, past[2]!);
    const failure = result ? undefined : readEdgeFailure(root, past[2]!);
    if (failure && failure.graphId === past[1]) return jsonResponse({ ok: false, error: failure.error, ...(failure.lines ? { lines: failure.lines } : {}) } satisfies PlayResponse, refusalStatus(failure.error));
    if (!result || result.graphId !== past[1]) return jsonResponse({ ok: false, error: `play-not-found: ${past[2]}` } satisfies PlayResponse, 404);
    const edgeFile = join(playDir(root, result.playId), 'edges.json');
    const edges: EdgeReport | undefined = existsSync(edgeFile) ? JSON.parse(readFileSync(edgeFile, 'utf8')) : undefined;
    return jsonResponse({ ok: true, play: result, ...(edges ? { edges } : {}), liveFirstFiringWindow: policy.liveFirstFiringWindow } satisfies PlayResponse);
  }
  return jsonResponse({ ok: false, error: 'not-found' }, 404);
}

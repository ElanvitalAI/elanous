// DESKTOP-WORK-CANVAS · ARTIFACTS-LEDGER — the daemon's read/append surface for the Work view (owner credential only):
//   GET  /v1/organs?after=&waitMs=                    organs on this host, latest first ⊕ `version` (long-poll: waits for any
//                                                     append past version `after` · the chat's Elan stage · DESKTOP-ELAN-STAGE)
//   GET  /v1/work/stage-policy                        the Elan stage's numbers and words (graphs/policies/elan-stage.yaml)
//   GET  /v1/organs/<organ>/events?after=&waitMs=     organ-event@1 page { organ, gen, events, done } (long-poll ≤ waitMaxMs)
//   POST /v1/organs/<organ>/events                    append { events:[…], root?, project?, reset? } (a runner · a replay)
//   GET  /v1/organs/<organ>/board                     the Kanban board (work-board.ts)
//   GET  /v1/work/graph-runs/<graph>/<runId>/board    a graph runner v2 run as a board
//   GET  /v1/artifacts?project=&organ=                the shelf (artifacts-ledger.ts fold)
//   POST /v1/artifacts                                register one artifact directly { artifact, path?, project?, organ?, owner? }
//   GET  /v1/artifacts/<id>                           one artifact (with its version chain)
//   GET  /v1/artifacts/<id>/file                      its bytes (Range supported · only the registered file)
//   GET  /v1/artifacts/<id>/snapshot                  an HTML file drawn as PNG (artifact-snapshot.ts · the chat card's fallback)

import { readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, join } from 'node:path';
import type { ArtifactRegistration, ArtifactsLedger } from './artifacts-ledger.js';
import { elanStagePolicy } from './elan-stage-policy.js';
import { graphRunEvents } from './graph-run-board.js';
import type { OrganEvent } from './organ-event.js';
import type { OrganEventStore } from './organ-event-store.js';
import { workBoard } from './work-board.js';
import type { WorkCanvasPolicy } from './work-policy.js';
import { teamRunPolicy } from '../kit/team-run/policy.js';
import { teamRunAt } from '../kit/team-run/run.js';
import type { GraphRunView } from '../graph-runner/graph-run-api.js';
import { graphRunView } from '../graph-runner/graph-run-api.js';
import type { GraphRunState } from '../graph-runner/runner.js';

export interface WorkCanvasApiDeps {
  readonly authorize: (req: Request) => boolean;
  readonly store: OrganEventStore;
  readonly ledger: ArtifactsLedger;
  readonly policy: WorkCanvasPolicy;
  /** Where graph runner v2 keeps run states (<instance root>/graph-runs). */
  readonly graphRunsDir: string;
  readonly now?: () => Date;
  /** DESKTOP-HITL-CARD — close asks answered on another surface before a board is read (src/work-canvas/hitl.ts). */
  readonly syncAsks?: () => void;
  /** DESKTOP-HTML-WIDGET-INLINE-RENDER — the PNG of an HTML artifact file (null = cannot be drawn on this host). */
  readonly snapshot?: (file: string) => Promise<string | null>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

const ORGAN_EVENTS = /^\/v1\/organs\/([^/]+)\/events$/;
const ORGAN_STOP = /^\/v1\/organs\/([^/]+)\/stop$/;
const ORGAN_BOARD = /^\/v1\/organs\/([^/]+)\/board$/;
const GRAPH_BOARD = /^\/v1\/work\/graph-runs\/([a-z0-9-]+)\/([A-Za-z0-9._-]+)\/board$/;
const ARTIFACT = /^\/v1\/artifacts\/([a-f0-9]{16})$/;
const ARTIFACT_FILE = /^\/v1\/artifacts\/([a-f0-9]{16})\/file$/;
const ARTIFACT_SNAPSHOT = /^\/v1\/artifacts\/([a-f0-9]{16})\/snapshot$/;

export function isWorkCanvasPath(pathname: string): boolean {
  return pathname === '/v1/organs' || pathname.startsWith('/v1/organs/') || pathname.startsWith('/v1/work/') || pathname === '/v1/artifacts' || pathname.startsWith('/v1/artifacts/');
}

const decode = (raw: string): string | null => { try { return decodeURIComponent(raw); } catch { return null; } };
const intParam = (url: URL, key: string, fallback: number): number => {
  const v = Number(url.searchParams.get(key));
  return Number.isSafeInteger(v) && v >= 0 ? v : fallback;
};

async function readBody(req: Request, max: number): Promise<{ body: unknown } | { error: Response }> {
  const length = Number(req.headers.get('content-length') ?? '0');
  if (length > max) return { error: json({ error: 'too-large', max }, 413) };
  const text = await req.text();
  if (Buffer.byteLength(text, 'utf8') > max) return { error: json({ error: 'too-large', max }, 413) };
  try { return { body: JSON.parse(text) }; } catch { return { error: json({ error: 'bad-json' }, 400) }; }
}

/** The bytes of a local file, honouring one `Range: bytes=a-b` (video seeking). */
export function fileResponse(file: string, req: Request, policy: WorkCanvasPolicy): Response {
  let size: number;
  try { const st = statSync(file); if (!st.isFile()) return json({ error: 'not-a-file' }, 404); size = st.size; } catch { return json({ error: 'file-missing' }, 404); }
  if (size > policy.artifacts.serveMaxBytes) return json({ error: 'too-large-to-serve', max: policy.artifacts.serveMaxBytes }, 413);
  const ext = extname(file).replace(/^\./, '').toLowerCase();
  const type = policy.artifacts.mime[ext] ?? 'application/octet-stream';
  const headers: Record<string, string> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  // A page of the organ's own (html) previews in a sandboxed frame; it never gets the daemon's origin powers.
  if (ext === 'html' || ext === 'htm' || ext === 'svg') headers['content-security-policy'] = 'sandbox allow-scripts';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
  const data = readFileSync(file);
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    end = Math.min(end, size - 1);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    start = Math.max(0, start);
    return new Response(data.subarray(start, end + 1), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
  }
  return new Response(data, { status: 200, headers: { ...headers, 'content-length': String(size) } });
}

function pngResponse(png: string): Response {
  try {
    return new Response(readFileSync(png), { status: 200, headers: { 'content-type': 'image/png', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
  } catch { return json({ error: 'snapshot-unavailable' }, 404); }
}

export async function handleWorkCanvas(req: Request, deps: WorkCanvasApiDeps): Promise<Response | null> {
  const url = new URL(req.url);
  const { pathname } = url;
  if (!isWorkCanvasPath(pathname)) return null;
  if (!deps.authorize(req)) return json({ error: 'unauthorized' }, 401);
  const method = req.method;
  const now = deps.now ?? (() => new Date());
  const { store, ledger, policy } = deps;

  if (pathname === '/v1/organs') {
    if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
    const waitMs = intParam(url, 'waitMs', 0);
    const version = waitMs > 0 && url.searchParams.has('after') && store.waitList
      ? await store.waitList(intParam(url, 'after', 0), waitMs, req.signal)
      : store.version?.() ?? 0;
    // The one line of a chat asks for what this chat started: `open` = the runs that still go on in this service.
    const chat = url.searchParams.get('chat');
    if (chat) {
      const organs = store.list({ chat });
      const { line, stop } = teamRunPolicy();
      return json({ organs, version, open: organs.flatMap((row) => teamRunAt(row.organ) ? [row.organ] : []), line, stopSentences: [...stop.sentences] });
    }
    return json({ organs: store.list(), version });
  }

  if (pathname === '/v1/work/stage-policy') {
    if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
    return json({ policy: elanStagePolicy(policy) });
  }

  const events = ORGAN_EVENTS.exec(pathname);
  if (events) {
    const organ = decode(events[1]!);
    if (!organ) return json({ error: 'bad-organ' }, 400);
    if (method === 'GET') {
      const after = intParam(url, 'after', 0);
      const waitMs = intParam(url, 'waitMs', 0);
      const limit = intParam(url, 'limit', policy.store.pageMax) || policy.store.pageMax;
      const page = waitMs > 0 ? await store.wait(organ, after, waitMs, req.signal) : store.read(organ, after, limit);
      return page ? json(page) : json({ error: 'not-found', organ }, 404);
    }
    if (method === 'POST') {
      const read = await readBody(req, policy.store.requestMaxBytes);
      if ('error' in read) return read.error;
      const b = read.body as { events?: unknown; root?: unknown; project?: unknown; chat?: unknown; reset?: unknown } | unknown[];
      const list = Array.isArray(b) ? b : Array.isArray(b?.events) ? (b.events as unknown[]) : null;
      if (!list) return json({ error: 'events must be a list' }, 400);
      const o = Array.isArray(b) ? {} : b;
      if (o.root !== undefined && o.root !== null && (typeof o.root !== 'string' || !isAbsolute(o.root))) return json({ error: 'root must be an absolute folder' }, 400);
      const r = store.append(organ, list, {
        ...(o.root !== undefined ? { root: (o.root as string | null) } : {}),
        ...(typeof o.project === 'string' ? { project: o.project } : {}),
        ...(typeof o.chat === 'string' ? { chat: o.chat } : {}),
        reset: o.reset === true,
      });
      return 'error' in r ? json({ error: r.error }, 400) : json({ ok: true, ...r });
    }
    return json({ error: 'method-not-allowed' }, 405);
  }

  // «Stop» on the line: the members of this one run end, and whoever did not is named. The chat itself goes on.
  const stopping = ORGAN_STOP.exec(pathname);
  if (stopping) {
    if (method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
    const run = teamRunAt(decode(stopping[1]!) ?? '');
    if (!run) return json({ error: 'not-running' }, 404);
    const { ended, left } = await run.stop('The person stopped the team.');
    return json({ ended, left });
  }

  const board = ORGAN_BOARD.exec(pathname);
  if (board) {
    if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
    const organ = decode(board[1]!);
    deps.syncAsks?.();
    const all = organ ? store.all(organ) : null;
    if (!all) return json({ error: 'not-found', organ }, 404);
    return json({ board: workBoard(all, policy, now()), meta: store.meta(organ!) });
  }

  const graphBoard = GRAPH_BOARD.exec(pathname);
  if (graphBoard) {
    if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
    let state: GraphRunState;
    try { state = JSON.parse(readFileSync(join(deps.graphRunsDir, graphBoard[1]!, `${graphBoard[2]}.json`), 'utf8')) as GraphRunState; } catch { return json({ error: 'not-found' }, 404); }
    const view: GraphRunView = graphRunView(state);
    return json({ board: workBoard(graphRunEvents(view) as unknown as OrganEvent[], policy, now()) });
  }

  if (pathname === '/v1/artifacts') {
    if (method === 'GET') {
      const project = url.searchParams.get('project') ?? undefined;
      const organ = url.searchParams.get('organ') ?? undefined;
      return json({ artifacts: ledger.list({ ...(project ? { project } : {}), ...(organ ? { organ } : {}) }) });
    }
    if (method === 'POST') {
      const read = await readBody(req, policy.store.requestMaxBytes);
      if ('error' in read) return read.error;
      const b = (read.body ?? {}) as Record<string, unknown>;
      const a = b.artifact as Record<string, unknown> | undefined;
      if (!a || typeof a.id !== 'string' || !a.id) return json({ error: 'artifact.id is required' }, 400);
      const path = typeof b.path === 'string' ? b.path : null;
      if (path !== null) {
        if (!isAbsolute(path)) return json({ error: 'path must be absolute' }, 400);
        try { if (!statSync(path).isFile()) return json({ error: 'path is not a file' }, 400); } catch { return json({ error: 'path does not exist' }, 400); }
      }
      const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
      const reg: ArtifactRegistration = {
        v: 1, type: 'artifact.registered', at: now().toISOString(), organ: str(b.organ), gen: null, project: str(b.project), node: str(b.node), dept: null,
        owner: str(b.owner), color: null,
        artifact: { id: a.id, ...(str(a.kind) ? { kind: a.kind as string } : {}), ...(str(a.title) ? { title: a.title as string } : {}), ...(str(a.sub) ? { sub: a.sub as string } : {}), ...(str(a.url) ? { url: a.url as string } : {}), ...(str(a.supersedes) ? { supersedes: a.supersedes as string } : {}), ...(typeof a.version === 'number' ? { version: a.version } : {}) },
        file: path,
      };
      ledger.register([reg]);
      return json({ ok: true, artifact: ledger.list({}).find((v) => v.ref === a.id && v.organ === reg.organ) ?? null });
    }
    return json({ error: 'method-not-allowed' }, 405);
  }

  const fileMatch = ARTIFACT_FILE.exec(pathname);
  if (fileMatch) {
    if (method !== 'GET' && method !== 'HEAD') return json({ error: 'method-not-allowed' }, 405);
    const found = ledger.find(fileMatch[1]!);
    if (!found) return json({ error: 'not-found' }, 404);
    if (!found.file) return found.view.url ? Response.redirect(found.view.url, 302) : json({ error: 'no-local-file' }, 404);
    return fileResponse(found.file, req, policy);
  }

  const snapMatch = ARTIFACT_SNAPSHOT.exec(pathname);
  if (snapMatch) {
    if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
    const found = ledger.find(snapMatch[1]!);
    if (!found) return json({ error: 'not-found' }, 404);
    if (!found.file || !/\.html?$/i.test(found.file)) return json({ error: 'not-an-html-file' }, 404);
    const png = deps.snapshot ? await deps.snapshot(found.file) : null;
    return png ? pngResponse(png) : json({ error: 'snapshot-unavailable' }, 404);
  }

  const one = ARTIFACT.exec(pathname);
  if (one) {
    if (method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
    const found = ledger.find(one[1]!);
    return found ? json({ artifact: found.view, file: found.file }) : json({ error: 'not-found' }, 404);
  }
  return json({ error: 'not-found' }, 404);
}

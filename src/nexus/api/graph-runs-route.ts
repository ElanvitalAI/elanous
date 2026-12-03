import { findGraphFile } from '../../graph-runner/graph-file-lookup.js';
import { readGraphRunEvents, graphRunEventLedgerPath } from '../../graph-runner/graph-run-event-ledger.js';
import { createGraphRunHost, isGraphRunSegment, parseGraphRunOrigin, type GraphRunHost } from '../../graph-runner/graph-run-host.js';
import {
  listGraphExternalSubscriptions,
  saveGraphExternalSubscription,
  type GraphExternalSubscriptionChannel,
} from '../../graph-runner/graph-run-msg-subscriptions.js';
import { matchesGraphSubscriptionEvent } from '../../graph-runner/graph-subscriptions.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { jsonResponse } from './json-response.js';

export const GRAPH_RUNS_PATH = '/v1/graph-runs';
export const GRAPH_RUNS_SUBSCRIPTIONS_PATH = '/v1/graph-runs/subscriptions';
const GRAPH_RUN_EVENTS_PATH_RE = /^\/v1\/graph-runs\/([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)\/events$/;

export interface GraphRunsRouteDeps {
  readonly host?: GraphRunHost;
  readonly root?: string;
  /** The caller holds the local trusted bearer. Nothing else (session, same-origin, loopback, noAuth) may start a run or subscribe externally. */
  readonly trusted?: boolean;
}

export function isGraphRunsRoutePath(method: string, pathname: string): boolean {
  if (method === 'POST' && pathname === GRAPH_RUNS_PATH) return true;
  if ((method === 'POST' || method === 'GET') && pathname === GRAPH_RUNS_SUBSCRIPTIONS_PATH) return true;
  if (method === 'GET' && GRAPH_RUN_EVENTS_PATH_RE.test(pathname)) return true;
  return false;
}

let defaultHost: GraphRunHost | undefined;
function hostOf(deps: GraphRunsRouteDeps): GraphRunHost {
  return deps.host ?? (defaultHost ??= createGraphRunHost({ resolveGraphFile: graphId => findGraphFile(graphId) }));
}

const STATUS = { 'graph-not-found': 404, 'bad-origin': 400, 'bad-request': 400, 'record-write-failed': 500 } as const;
const BODY_FIELDS: ReadonlySet<string> = new Set(['graphId', 'input', 'origin']);
const SUBSCRIPTION_BODY_FIELDS: ReadonlySet<string> = new Set(['graphId', 'runId', 'channel', 'target', 'type', 'nodeId', 'outcome', 'id']);

/**
 * Handles:
 * - POST /v1/graph-runs {graphId, input?, origin} → 202 {runId, status:'started'}
 * - POST /v1/graph-runs/subscriptions {graphId, runId?, channel, target, type?, nodeId?, outcome?} → 201 {ok, subscription}
 * - GET /v1/graph-runs/subscriptions?graphId=<id>[&runId=<id>] → 200 {subscriptions}
 * - GET /v1/graph-runs/:graphId/:runId/events[?node=&type=&outcome=&after=&format=sse|json] → SSE or JSON event stream
 */
export async function handleGraphRunsRoute(req: Request, pathname: string, deps: GraphRunsRouteDeps = {}): Promise<Response | null> {
  if (pathname === GRAPH_RUNS_SUBSCRIPTIONS_PATH) {
    if (!deps.trusted) return jsonResponse({ error: 'unauthorized' }, 401);
    const root = deps.root ?? effectiveInstanceRoot();
    if (req.method === 'GET') {
      const url = new URL(req.url);
      const graphId = url.searchParams.get('graphId') ?? '';
      const runId = url.searchParams.get('runId') ?? undefined;
      if (!isGraphRunSegment(graphId)) return jsonResponse({ error: 'bad-request' }, 400);
      if (runId !== undefined && !isGraphRunSegment(runId)) return jsonResponse({ error: 'bad-request' }, 400);
      return jsonResponse({ subscriptions: listGraphExternalSubscriptions(root, graphId, runId) }, 200);
    }
    if (req.method === 'POST') {
      let body: unknown;
      try { body = await req.json(); } catch { body = null; }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'bad-request' }, 400);
      if (Object.keys(body).some(field => !SUBSCRIPTION_BODY_FIELDS.has(field))) return jsonResponse({ error: 'bad-request' }, 400);
      const rec = body as Record<string, unknown>;
      if (typeof rec.graphId !== 'string' || typeof rec.channel !== 'string' || typeof rec.target !== 'string') {
        return jsonResponse({ error: 'bad-request' }, 400);
      }
      const match: Record<string, string> = {};
      if (typeof rec.nodeId === 'string' && rec.nodeId.trim()) match.nodeId = rec.nodeId.trim();
      if (typeof rec.outcome === 'string' && rec.outcome.trim()) match.outcome = rec.outcome.trim();
      try {
        const subscription = saveGraphExternalSubscription(root, {
          ...(typeof rec.id === 'string' ? { id: rec.id } : {}),
          graphId: rec.graphId,
          ...(typeof rec.runId === 'string' ? { runId: rec.runId } : {}),
          channel: rec.channel as GraphExternalSubscriptionChannel,
          target: rec.target,
          ...(typeof rec.type === 'string' ? { type: rec.type } : {}),
          ...(Object.keys(match).length ? { match } : {}),
        });
        return jsonResponse({ ok: true, subscription }, 201);
      } catch (error) {
        return jsonResponse({ error: error instanceof Error ? error.message : 'bad-request' }, 400);
      }
    }
    return jsonResponse({ error: 'method-not-allowed' }, 405);
  }

  const eventsMatch = GRAPH_RUN_EVENTS_PATH_RE.exec(pathname);
  if (eventsMatch) {
    if (req.method !== 'GET') return jsonResponse({ error: 'method-not-allowed' }, 405);
    if (!deps.trusted) return jsonResponse({ error: 'unauthorized' }, 401);
    const graphId = eventsMatch[1]!;
    const runId = eventsMatch[2]!;
    const url = new URL(req.url);
    const nodeFilter = url.searchParams.get('node') ?? undefined;
    const typeFilter = url.searchParams.get('type') ?? undefined;
    const outcomeFilter = url.searchParams.get('outcome') ?? undefined;
    const afterRaw = url.searchParams.get('after');
    const afterSeq = afterRaw ? Number(afterRaw) : 0;
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0) return jsonResponse({ error: 'bad-request' }, 400);
    const root = deps.root ?? effectiveInstanceRoot();
    const ledgerPath = graphRunEventLedgerPath(root, graphId, runId);
    const match: Record<string, string> = {
      ...(nodeFilter ? { nodeId: nodeFilter } : {}),
      ...(outcomeFilter ? { outcome: outcomeFilter } : {}),
    };
    const events = readGraphRunEvents(ledgerPath, afterSeq, typeFilter).filter((ev) =>
      matchesGraphSubscriptionEvent(ev, Object.keys(match).length ? match : undefined),
    );
    const wantSse = url.searchParams.get('format') === 'sse'
      || (req.headers.get('accept') ?? '').includes('text/event-stream');
    if (wantSse) {
      const frames = events.map((ev) => `id: ${ev.sequence}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`).join('');
      return new Response(frames, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' },
      });
    }
    return jsonResponse({ graphId, runId, events }, 200);
  }

  if (pathname !== GRAPH_RUNS_PATH) return null;
  if (req.method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);
  if (!deps.trusted) return jsonResponse({ error: 'unauthorized' }, 401);
  let body: unknown;
  try { body = await req.json(); } catch { body = null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'bad-request' }, 400);
  // A field this stage does not honour (for example a retry key) is refused, never silently ignored.
  if (Object.keys(body).some(field => !BODY_FIELDS.has(field))) return jsonResponse({ error: 'bad-request' }, 400);
  const { graphId, input, origin } = body as Record<string, unknown>;
  const result = hostOf(deps).start({ graphId, input, origin: parseGraphRunOrigin(origin) });
  if (!result.ok) return jsonResponse({ error: result.error }, STATUS[result.error]);
  return jsonResponse({ runId: result.runId, status: result.status }, 202);
}

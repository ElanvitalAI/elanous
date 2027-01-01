import { hostname } from 'node:os';
import type { ExecRequestRunner } from '../../exec-requests/runner.js';
import remoteHostPolicy from '../../../graphs/policies/els-remote-ls.yaml';

export interface RunningWorkItem {
  id: string;
  kind: string;
  title: string;
  where: string;
  since: string;
  stops: boolean;
  stopReason: string;
}

export interface SilentComputer {
  id: string;
  name: string;
  lastSeen: string | null;
}

export interface RunningWorkComputer {
  id: string;
  name: string;
  ownerId?: string;
  lastSeen?: string | null;
  call: (req: Request) => Promise<Response>;
}

export interface RunningComputersOpts {
  ownerId: string;
  computers: () => readonly RunningWorkComputer[] | Promise<readonly RunningWorkComputer[]>;
  localName?: string;
  timeoutMs?: number;
}

export interface RunningWorkSource {
  list: () => RunningWorkItem[] | Promise<RunningWorkItem[]>;
  stop?: (id: string) => Promise<{ status: number; body: Record<string, unknown> }>;
}

export interface RunningRouteOpts {
  execRequests?: ExecRequestRunner;
  runningSources?: readonly RunningWorkSource[];
  runningComputers?: RunningComputersOpts;
}

// Use the same per-host response tolerance as remote host reads.
const DEFAULT_TIMEOUT_MS = remoteHostPolicy.remote_ls.timeout_ms;
const BASE_UNAVAILABLE = ['chat turns', 'rule work', 'weaves', 'headquarters internal work'] as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function callWithTimeout(computer: RunningWorkComputer, req: Request, timeoutMs: number): Promise<Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      computer.call(req),
      // Bound a silent computer so it cannot hold the list or stop request open.
      new Promise<Response>((_, reject) => { timer = setTimeout(() => reject(new Error('computer-timeout')), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function sameOwnerComputers(ownerId: string, all: readonly RunningWorkComputer[]): RunningWorkComputer[] {
  if (!ownerId) return [];
  return all.filter((computer) => computer.ownerId === ownerId);
}

export async function handleRunningList(req: Request, opts: RunningRouteOpts, fallbackRunner: () => ExecRequestRunner): Promise<Response> {
  const unavailable: string[] = [...BASE_UNAVAILABLE];
  const localWhere = opts.runningComputers?.localName || hostname();
  let items: RunningWorkItem[] = [];
  try {
    const requests = (opts.execRequests ?? fallbackRunner()).store.list();
    if (
      requests.some(
        (item) =>
          !['planning', 'running', 'done', 'failed'].includes(item.status) ||
          typeof item.id !== 'string' ||
          typeof item.createdAt !== 'string' ||
          !Array.isArray(item.seats),
      )
    ) {
      throw new Error('invalid handed-over work record');
    }
    items = requests
      .filter((item) => item.status === 'planning' || item.status === 'running')
      .map((item) => ({
        id: item.id,
        kind: 'handed-over',
        title: item.seats[0]?.title || 'Handed-over work',
        where: localWhere,
        since: item.createdAt,
        stops: false,
        stopReason: 'No safe stop is available for this work.',
      }));
  } catch {
    unavailable.push('handed-over work');
  }

  if (opts.runningSources) {
    for (const source of opts.runningSources) {
      try {
        const extra = await source.list();
        for (const item of extra) {
          items.push({ ...item, where: item.where || localWhere });
        }
      } catch {
        // Ignore individual failing custom source without dropping other sources.
      }
    }
  }

  if (!opts.runningComputers) {
    return jsonResponse({ items, unavailable });
  }

  const timeoutMs = opts.runningComputers.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const peers = sameOwnerComputers(opts.runningComputers.ownerId, await opts.runningComputers.computers());
  const silentComputers: SilentComputer[] = [];
  const auth = req.headers.get('authorization');

  await Promise.all(
    peers.map(async (peer) => {
      try {
        const headers: Record<string, string> = {};
        if (auth) headers.authorization = auth;
        const res = await callWithTimeout(peer, new Request('http://peer/v1/running', { method: 'GET', headers }), timeoutMs);
        if (!res.ok) throw new Error(`peer status ${res.status}`);
        const data = (await res.json()) as { items?: unknown };
        if (!data || !Array.isArray(data.items)) throw new Error('invalid peer payload');
        for (const raw of data.items) {
          if (raw && typeof raw === 'object' && typeof (raw as RunningWorkItem).id === 'string') {
            const item = raw as RunningWorkItem;
            items.push({ ...item, where: item.where || peer.name });
          }
        }
      } catch {
        silentComputers.push({ id: peer.id, name: peer.name, lastSeen: peer.lastSeen ?? null });
      }
    }),
  );

  return jsonResponse({ items, unavailable, silentComputers });
}

export async function handleRunningStop(req: Request, opts: RunningRouteOpts, fallbackRunner: () => ExecRequestRunner): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: 'bad-request' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || typeof (body as { id?: unknown }).id !== 'string') {
    return jsonResponse({ error: 'bad-request' }, 400);
  }
  const { id, where } = body as { id: string; where?: unknown };
  if (where !== undefined && typeof where !== 'string') {
    return jsonResponse({ error: 'bad-request' }, 400);
  }

  try {
    const item = (opts.execRequests ?? fallbackRunner()).store.get(id);
    if (item) {
      if (item.status === 'done' || item.status === 'failed') return jsonResponse({ status: 'already-ended' });
      if (item.status !== 'planning' && item.status !== 'running') return jsonResponse({ error: 'unknown-status' }, 503);
      return jsonResponse({ status: 'unsupported', reason: 'No safe stop is available for this work.' });
    }
  } catch {
    return jsonResponse({ error: 'source-unavailable', source: 'handed-over work' }, 503);
  }

  if (opts.runningSources) {
    for (const source of opts.runningSources) {
      if (!source.stop) continue;
      const result = await source.stop(id);
      if (result.status !== 404) return jsonResponse(result.body, result.status);
    }
  }

  if (opts.runningComputers) {
    const timeoutMs = opts.runningComputers.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const peers = sameOwnerComputers(opts.runningComputers.ownerId, await opts.runningComputers.computers());
    const targets = where ? peers.filter((peer) => peer.name === where || peer.id === where) : peers;
    const auth = req.headers.get('authorization');

    for (const peer of targets) {
      try {
        const headers: Record<string, string> = { 'content-type': 'application/json' };
        if (auth) headers.authorization = auth;
        const res = await callWithTimeout(
          peer,
          new Request('http://peer/v1/running/stop', {
            method: 'POST',
            headers,
            body: JSON.stringify({ id }),
          }),
          timeoutMs,
        );
        if (res.status === 404) continue;
        const payload = await res.json().catch(() => ({ error: 'invalid-peer-response' }));
        return jsonResponse(payload, res.status);
      } catch {
        if (where) {
          return jsonResponse(
            { error: 'computer-silent', computer: { id: peer.id, name: peer.name, lastSeen: peer.lastSeen ?? null } },
            503,
          );
        }
      }
    }
  }

  // Do not infer that an unknown ID was finished: it may belong to another source.
  return jsonResponse({ error: 'unknown-work' }, 404);
}

// kit/hq-query-gate/worker — one thread of the gate inside nexus (a lane: `walk` = the work-next read model · `door` = msg list
// and the remote hands' ledger door). A git/gh/pane read here blocks only this thread (never the daemon's event loop); queries
// are answered one at a time, so the shared context is never built twice at once and a door call's seat env never mixes.
//
// HQ-CLI-RESIDENT: each request carries its deadline — a query still queued when its caller already gave up (503 → CLI path)
// is dropped, never computed for nobody · the thread says `started` when it begins one, so the wedge rule times the RUNNING
// query, not the queue (worker-client).
import { setElanousConfigDir } from '../../elanous-config-dir.js';
import { parentPort, isMainThread, workerData } from 'node:worker_threads';
import type { HqAnswer, HqQuery, HqToolQuery } from './index.js';

export type WorkerRequest =
  | { readonly id: number; readonly op: 'query'; readonly q: HqQuery; readonly deadline?: number }
  | { readonly id: number; readonly op: 'stats' }
  | { readonly id: number; readonly op: 'cancel' };
export type WorkerReply =
  | { readonly id: number; readonly ok: true; readonly answer?: HqAnswer; readonly stats?: Record<string, number> }
  | { readonly id: number; readonly ok: false; readonly error: string }
  | { readonly id: number; readonly started: true };

export interface DoorStats { door: number; dropped: number }

/** Run one remote-hand door call in this thread under the wrapper's seat and host (the CLI door's env), restored after. */
export async function runDoorQuery(q: HqToolQuery, env: NodeJS.ProcessEnv = process.env): Promise<HqAnswer> {
  const { runHqToolDoor } = require('../remote-hand/hq-tool-door.js') as typeof import('../remote-hand/hq-tool-door.js');
  const { formatHqDoorAnswer } = require('../remote-hand/hq-ledger.js') as typeof import('../remote-hand/hq-ledger.js');
  // The ledger writers read the actor from ELANOUS_TRACK (release-loop/checklist `by`) — the same env the CLI door runs under.
  const keys = ['ELANOUS_TRACK', 'ELANOUS_REMOTE_HOST'] as const;
  const saved = keys.map((k) => [k, env[k]] as const);
  env.ELANOUS_TRACK = q.seat;
  env.ELANOUS_REMOTE_HOST = q.host;
  try {
    const { answer, exit } = await runHqToolDoor(q.runtime, {
      argsB64: q.argsB64, ...(q.surface ? { surface: q.surface } : {}), ...(q.requestId ? { requestId: q.requestId } : {}),
    }, { env: { ...env } });
    return { kind: 'answered', code: exit, stdout: formatHqDoorAnswer(answer), stderr: '', ageMs: 0, source: 'door' };
  } finally {
    for (const [k, v] of saved) { if (v === undefined) delete env[k]; else env[k] = v; }
  }
}

if (!isMainThread && parentPort) {
  if (workerData?.config) setElanousConfigDir(workerData.config, 'flag');
  const port = parentPort;
  let model: ReturnType<typeof import('./read-model.js').liveReadModel> | undefined;
  let viewStats: Record<string, number> | undefined;
  const door: DoorStats = { door: 0, dropped: 0 };
  const cancelled = new Set<number>();
  const modelOf = (): NonNullable<typeof model> => {
    if (!model) {
      const { liveReadModel } = require('./read-model.js') as typeof import('./read-model.js');
      const { liveHqGatePolicy } = require('./index.js') as typeof import('./index.js');
      model = liveReadModel(() => liveHqGatePolicy());
    }
    return model;
  };
  const handle = async (req: WorkerRequest): Promise<WorkerReply> => {
    try {
      if (req.op === 'stats') return { id: req.id, ok: true, stats: { ...(model ? model.stats() : {}), ...door, ...viewStats } };
      if (req.op === 'cancel') return { id: req.id, ok: false, error: 'cancelled' };
      if (cancelled.delete(req.id)) { door.dropped++; return { id: req.id, ok: false, error: 'dropped: cancelled by caller' }; }
      if (req.deadline !== undefined && Date.now() > req.deadline) { door.dropped++; return { id: req.id, ok: false, error: 'dropped: the caller gave up before it started' }; }
      port.postMessage({ id: req.id, started: true } satisfies WorkerReply);
      if (req.q.query === 'side-ls' || req.q.query === 'checklist-status') {
        const { views } = await import('./views.js');
        viewStats = views.stats;
        return { id: req.id, ok: true, answer: await views.read(req.q) };
      }
      if (req.q.query === 'hq-tool') { door.door++; return { id: req.id, ok: true, answer: await runDoorQuery(req.q) }; }
      return { id: req.id, ok: true, answer: modelOf().run(req.q) };
    } catch (e) {
      return { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  };
  // One at a time (a door call awaits; the next waits for it) — the seat env of one call never leaks into another.
  let chain: Promise<void> = Promise.resolve();
  port.on('message', (req: WorkerRequest) => {
    if (req.op === 'cancel') { cancelled.add(req.id); return; }
    chain = chain.then(async () => {
      await new Promise<void>((r) => setImmediate(r));
      port.postMessage(await handle(req));
    });
  });
}

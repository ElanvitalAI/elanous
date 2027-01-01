// kit/hq-query-gate/worker-client — nexus's side of one gate thread: started on the first query, one request map,
// a per-query budget (over it → the caller's 503 → the CLI path) and a wedge rule (the RUNNING query has not answered for
// workerWedgeMs → the thread is ended and the next query starts a new one).
// HQ-CLI-RESIDENT: the wedge rule used to time the oldest unanswered request — queue included — so a backlog behind one slow
// walk ended a healthy thread every ~35 s and threw its shared context away (gcp1 12-04: 65 restarts · 579/1028 failed). Now the
// thread reports `started` and only the running query's age counts; each request carries its deadline so a queued one whose
// caller gave up is dropped by the thread.
import { getElanousConfigDirOverride } from '../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { stateDirSourceForChild } from '../../instance/state-dir-source.js';
import { Worker } from 'node:worker_threads';
import type { HqAnswer, HqGatePolicy, HqQuery } from './index.js';
import type { WorkerReply, WorkerRequest } from './worker.js';

type Pending = { resolve: (r: WorkerReply) => void; reject: (e: Error) => void; at: number; isWorkNext: boolean; workNext: boolean };

export function createWorkerRunner(policy: () => HqGatePolicy, opts: { url?: URL; log?: (event: string, f: Record<string, unknown>) => void } = {}): {
  run(q: HqQuery, timeoutMs: number): Promise<HqAnswer>;
  stats(): Promise<Record<string, number> | undefined>;
  close(): void;
} {
  const url = opts.url ?? new URL('./worker.ts', import.meta.url);
  const log = opts.log ?? (() => { /* quiet */ });
  let worker: Worker | null = null;
  let seq = 0;
  let restarts = 0;
  const pending = new Map<number, Pending>();
  /** every request the thread has not answered yet — timed-out ones included (they may still be running there) */
  const outstanding = new Set<number>();
  /** the request the thread is computing now and since when (its `started` line) */
  let running: { id: number; since: number } | null = null;

  const failAll = (why: string): void => {
    for (const p of pending.values()) p.reject(new Error(why));
    pending.clear();
    outstanding.clear();
    running = null;
  };
  const end = (why: string): void => {
    const w = worker;
    worker = null;
    failAll(why);
    if (w) { void w.terminate().catch(() => undefined); restarts++; log('worker-ended', { why, restarts }); }
  };
  const ensure = (): Worker => {
    // Wedge rule: the query the thread is running has not answered for workerWedgeMs → a new thread.
    if (worker && running && Date.now() - running.since > policy().workerWedgeMs) end('wedged');
    if (worker) return worker;
    // A copy of the env (never SHARE_ENV): a door call sets its seat in the thread's env only.
    const w = new Worker(url, { workerData: { config: getElanousConfigDirOverride() }, env: { ...process.env, ELANOUS_STATE_DIR: effectiveInstanceRoot(), ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(effectiveInstanceRoot()) } } as ConstructorParameters<typeof Worker>[1]);
    w.unref();
    w.on('message', (r: WorkerReply) => {
      if ('started' in r) { running = { id: r.id, since: Date.now() }; return; }
      outstanding.delete(r.id);
      if (running?.id === r.id) running = null;
      const p = pending.get(r.id); if (p) { pending.delete(r.id); p.resolve(r); }
    });
    w.on('error', (e) => { if (worker === w) end(`worker error: ${e instanceof Error ? e.message : String(e)}`); });
    w.on('exit', () => { if (worker === w) end('worker exited'); });
    worker = w;
    return w;
  };
  type Answered = Exclude<WorkerReply, { started: true }>;
  const ask = (req: { op: 'query'; q: HqQuery } | { op: 'stats' }, timeoutMs: number): Promise<Answered> => new Promise((resolve, reject) => {
    const id = ++seq;
    let w: Worker;
    try { w = ensure(); } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); return; }
    const isWorkNext = req.op === 'query' && req.q.query === 'work-next';
    // A walk whose caller already timed out can still occupy the serial lane for minutes.
    // Don't spend another caller's entire budget queued behind it: preserve the 503/CLI fallback.
    if (isWorkNext && running && !pending.has(running.id)) {
      log('walk-busy', { runningMs: Date.now() - running.since });
      reject(new Error('walk busy: previous caller timed out'));
      return;
    }
    // Bound each worker request so callers can fall back if the worker stalls.
    const timer = setTimeout(() => {
      if (pending.delete(id)) {
        if (isWorkNext && running?.id === id) {
          const runningMs = Date.now() - running.since;
          log('walk-timeout', { runningMs, timeoutMs });
          for (const [queuedId, queued] of [...pending.entries()]) {
            if (!queued.isWorkNext) continue;
            pending.delete(queuedId);
            log('walk-busy', { runningMs });
            if (worker === w) w.postMessage({ id: queuedId, op: 'cancel' } satisfies WorkerRequest);
            queued.reject(new Error('walk busy: previous caller timed out'));
          }
          for (const [queuedId, queued] of pending) if (queued.workNext) {
            pending.delete(queuedId);
            log('walk-busy', { runningMs });
            if (worker === w) w.postMessage({ id: queuedId, op: 'cancel' } satisfies WorkerRequest);
            queued.reject(new Error('walk busy: previous caller timed out'));
          }
        }
        reject(new Error(`no answer in ${timeoutMs} ms`));
      }
    }, timeoutMs);
    timer.unref?.();
    pending.set(id, { at: Date.now(), isWorkNext, workNext: req.op === 'query' && req.q.query === 'work-next', resolve: (r) => { clearTimeout(timer); resolve(r as Answered); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    outstanding.add(id);
    w.postMessage({ ...req, id, ...(req.op === 'query' ? { deadline: Date.now() + timeoutMs } : {}) } as WorkerRequest);
  });

  return {
    async run(q, timeoutMs) {
      const r = await ask({ op: 'query', q }, timeoutMs);
      if (!r.ok) throw new Error(r.error);
      if (!r.answer) throw new Error('empty answer');
      return r.answer;
    },
    async stats() {
      if (!worker) return { restarts };
      const r = await ask({ op: 'stats' }, 2_000).catch(() => null);
      return r?.ok && r.stats ? { ...r.stats, restarts } : { restarts };
    },
    close() { end('closed'); },
  };
}

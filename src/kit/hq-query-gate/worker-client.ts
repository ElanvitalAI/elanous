// kit/hq-query-gate/worker-client — nexus's side of the read-model thread: started on the first query, one request map,
// a per-query budget (over it → the caller's 503 → the wrapper's ssh path) and a wedge rule (no answer for workerWedgeMs →
// the thread is ended and the next query starts a new one).
import { Worker } from 'node:worker_threads';
import type { HqAnswer, HqGatePolicy, HqQuery } from './index.js';
import type { WorkerReply, WorkerRequest } from './worker.js';

type Pending = { resolve: (r: WorkerReply) => void; reject: (e: Error) => void; at: number };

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
  /** every request the thread has not answered yet — timed-out ones included (they still occupy the thread) */
  const outstanding = new Map<number, number>();

  const failAll = (why: string): void => {
    for (const p of pending.values()) p.reject(new Error(why));
    pending.clear();
    outstanding.clear();
  };
  const end = (why: string): void => {
    const w = worker;
    worker = null;
    failAll(why);
    if (w) { void w.terminate().catch(() => undefined); restarts++; log('worker-ended', { why, restarts }); }
  };
  const ensure = (): Worker => {
    // Wedge rule: the oldest unanswered request is older than workerWedgeMs → a new thread.
    const oldest = Math.min(...outstanding.values(), Infinity);
    if (worker && Date.now() - oldest > policy().workerWedgeMs) end('wedged');
    if (worker) return worker;
    const w = new Worker(url);
    w.unref();
    w.on('message', (r: WorkerReply) => { outstanding.delete(r.id); const p = pending.get(r.id); if (p) { pending.delete(r.id); p.resolve(r); } });
    w.on('error', (e) => { if (worker === w) end(`worker error: ${e instanceof Error ? e.message : String(e)}`); });
    w.on('exit', () => { if (worker === w) end('worker exited'); });
    worker = w;
    return w;
  };
  const ask = (req: { op: 'query'; q: HqQuery } | { op: 'stats' }, timeoutMs: number): Promise<WorkerReply> => new Promise((resolve, reject) => {
    const id = ++seq;
    let w: Worker;
    try { w = ensure(); } catch (e) { reject(e instanceof Error ? e : new Error(String(e))); return; }
    const timer = setTimeout(() => { if (pending.delete(id)) reject(new Error(`no answer in ${timeoutMs} ms`)); }, timeoutMs);
    timer.unref?.();
    pending.set(id, { at: Date.now(), resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    outstanding.set(id, Date.now());
    w.postMessage({ ...req, id } as WorkerRequest);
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

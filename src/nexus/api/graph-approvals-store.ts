// The last known answer to «which runs wait for a person», for as long as somebody asks. A question never waits for the disk: it gets
// what the last walk found and, when that is old, starts the next one. One walk at a time, in a worker.
import { Worker } from 'node:worker_threads';
import { debug } from '../../debug/log.js';
import { createApprovalScanner, type ApprovalScan, type WaitingRun } from './graph-approvals-scan.js';

/** Rest between walks is an implementation-level disk duty cycle, not operator policy; idle follows the page's polling interval. */
const REST_MS = 10_000, REST_TIMES = 10, REST_MOST_MS = 5 * 60_000;
/** Nobody asked for this long: no more walks, and the worker's memory goes back. A page asks every 30 s. */
const IDLE_MS = 2 * 60_000; // not-policy: four questions of the page (it asks each 30 s), so it follows the page and not an operator

export interface KnownApprovals { readonly runs: WaitingRun[]; /** no walk has ended yet: `runs` says nothing */ readonly counting: boolean; readonly unreadable: number }
interface Walker { scan(): Promise<ApprovalScan>; stop(): void }

function workerWalker(root: string, url: URL): Walker {
  const worker = new Worker(url, { workerData: { root } });
  worker.unref();
  let waiting: { done: (scan: ApprovalScan) => void; fail: (error: Error) => void } | null = null, dead: Error | null = null;
  const die = (error: Error): void => { dead = error; waiting?.fail(error); waiting = null; };
  worker.on('message', (message: { scan?: ApprovalScan; error?: string }) => { const w = waiting; waiting = null; if (message.scan) w?.done(message.scan); else w?.fail(new Error(message.error)); });
  worker.on('error', (error) => die(error instanceof Error ? error : new Error(String(error))));
  worker.on('exit', () => die(new Error('the worker ended')));
  return {
    scan: () => new Promise((done, fail) => { if (dead) return fail(dead); waiting = { done, fail }; worker.postMessage('scan'); }),
    stop: () => { void worker.terminate(); },
  };
}

export function createApprovalStore(root: string, opts: { workerUrl?: URL; restMs?: number; idleMs?: number } = {}) {
  const url = opts.workerUrl ?? new URL('./graph-approvals-scan-worker.ts', import.meta.url), restMs = opts.restMs ?? REST_MS, idleMs = opts.idleMs ?? IDLE_MS;
  let walker: Walker | null = null, inline = false, last: ApprovalScan | null = null, walking = false, askedAt = 0, nextAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null, generation = 0;

  const onThisThread = (): Walker => ({ scan: createApprovalScanner(root, { yields: true }).scan, stop: () => undefined });
  async function walk(started: number): Promise<ApprovalScan> {
    try { return await (walker ??= inline ? onThisThread() : workerWalker(root, url)).scan(); } catch (error) {
      if (started !== generation || inline) throw error;
      debug.log('approvals.graph', 'worker-failed', { message: String((error as Error)?.message ?? error).slice(0, 300), next: 'this thread, giving way' }, { level: 'warn' });
      walker?.stop();
      inline = true;
      return (walker = onThisThread()).scan();
    }
  }
  async function turn(): Promise<void> {
    timer = null;
    if (walking) return;
    if (Date.now() - askedAt > idleMs) { walker?.stop(); walker = null; return; }
    walking = true;
    const first = !last, started = generation;
    let rest = restMs;
    try {
      const result = await walk(started);
      if (started !== generation) return;
      last = result;
      if (!first) rest = Math.min(REST_MOST_MS, Math.max(restMs, REST_TIMES * last.durationMs));
      if (first || last.durationMs > 5_000) debug.log('approvals.graph', 'walked', { waiting: last.runs.length, read: last.read, unreadable: last.unreadable, ms: Math.round(last.durationMs), inline, restMs: Math.round(rest) });
    } catch (error) {
      if (started !== generation) return;
      rest = Math.max(restMs, 30_000);
      debug.log('approvals.graph', 'walk-failed', { message: String((error as Error)?.message ?? error).slice(0, 300) }, { level: 'warn' });
    }
    walking = false;
    nextAt = Date.now() + rest;
    plan(rest);
  }
  function plan(ms: number): void {
    if (timer || walking) return;
    timer = setTimeout(() => { void turn(); }, ms);
    timer.unref?.();
  }
  return {
    ask(): KnownApprovals {
      askedAt = Date.now();
      plan(Math.max(0, nextAt - askedAt));
      return { runs: last?.runs ?? [], counting: !last, unreadable: last?.unreadable ?? 0 };
    },
    stop(): void { generation++; if (timer) clearTimeout(timer); timer = null; walking = false; askedAt = 0; nextAt = 0; walker?.stop(); walker = null; },
  };
}

const stores = new Map<string, ReturnType<typeof createApprovalStore>>();
/** One store for each instance root of this process. */
export function knownApprovals(root: string): KnownApprovals {
  let store = stores.get(root);
  if (!store) stores.set(root, store = createApprovalStore(root));
  return store.ask();
}

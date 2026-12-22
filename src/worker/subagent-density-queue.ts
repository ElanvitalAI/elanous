import type { HostFact } from '../kit/resource-facts/types.js';
import { densityManaged, densityPolicy, densityRoom, densityView } from './subagent-density.js';

type Entry = { host: string; taskId: string; at: number; signal?: AbortSignal; reason?: string;
  start(release: () => void): Promise<void>; reject(error: Error): void; abort(): void };

/** One overflow port's reservations are synchronous; fresh guardian facts govern every admission. */
export function createDensityQueue(opts: { hosts: () => readonly HostFact[]; now?: () => number;
  log?: (event: string, data: Record<string, unknown>) => void }) {
  const now = opts.now ?? Date.now;
  const policy = densityPolicy();
  const key = (host: string) => host.trim().toLowerCase().split('.')[0]!;
  const active = new Map<string, Set<string>>();
  const managed = new Set<string>();
  const queue: Entry[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pumping = false;
  const log = (event: string, e: Entry) => {
    try { opts.log?.(event, { host: e.host, taskId: e.taskId, ...(e.reason ? { reason: e.reason } : {}) }); } catch { /* logging never owns a reservation */ }
  };
  const remove = (e: Entry) => {
    const i = queue.indexOf(e);
    if (i >= 0) queue.splice(i, 1);
    e.signal?.removeEventListener('abort', e.abort);
  };
  const roomFor = (name: string, hosts: readonly HostFact[] | undefined): number | undefined => {
    const host = hosts?.find(h => key(h.host) === name);
    if (densityManaged(host)) managed.add(name);
    if (!hosts) return 0;
    return managed.has(name) ? densityRoom(densityView(host, now()), [...(active.get(name) ?? [])]) : undefined;
  };
  function tick(): void {
    if (pumping) return;
    pumping = true;
    if (timer) { clearTimeout(timer); timer = undefined; }
    let hosts: readonly HostFact[] | undefined;
    try { hosts = opts.hosts(); } catch { /* unreadable facts hold admission until the next poll */ }
    const blocked = new Set<string>();
    for (const e of [...queue]) {
      if (e.signal?.aborted || now() - e.at >= policy.maxQueueMs) {
        remove(e); e.reject(new Error(e.signal?.aborted ? 'Subagent admission aborted' : 'Subagent admission timed out'));
        log('density.queue-ended', e); continue;
      }
      if (blocked.has(e.host)) continue;
      const room = roomFor(e.host, hosts);
      const reservations = active.get(e.host) ?? new Set<string>();
      if (room !== undefined && room < 1) {
        const reason = hosts ? densityView(hosts.find(h => key(h.host) === e.host), now()).reason : 'guardian unreadable';
        if (e.reason !== reason) { e.reason = reason; log('density.backpressure', e); }
        blocked.add(e.host); continue;
      }
      remove(e); reservations.add(e.taskId); active.set(e.host, reservations);
      log('density.admitted', e);
      void e.start(() => {
        reservations.delete(e.taskId);
        if (!reservations.size) active.delete(e.host);
        log('density.released', e); tick();
      });
    }
    pumping = false;
    if (queue.length) timer = setTimeout(tick, policy.pollMs);
  }
  return {
    room(host: string): number | undefined {
      try { return roomFor(key(host), opts.hosts()); } catch { return 0; }
    },
    run<T>(host: string, taskId: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
      host = key(host);
      if (signal?.aborted) return Promise.reject(new Error('Subagent admission aborted'));
      try {
        if (roomFor(host, opts.hosts()) === undefined) return Promise.resolve().then(work);
      } catch { /* unreadable facts enter the fail-closed queue */ }
      if (active.get(host)?.has(taskId) || queue.some(e => e.host === host && e.taskId === taskId))
        return Promise.reject(new Error('Duplicate subagent density reservation'));
      return new Promise<T>((resolve, reject) => {
        const e: Entry = { host, taskId, signal, at: now(), reject,
          start: async (release) => {
            try { let value: T; try { value = await work(); } finally { release(); } resolve(value); }
            catch (error) { reject(error); }
          },
          abort: () => { remove(e); reject(new Error('Subagent admission aborted')); log('density.queue-aborted', e); tick(); } };
        queue.push(e); signal?.addEventListener('abort', e.abort, { once: true });
        log('density.queued', e); tick();
      });
    },
    tick,
    snapshot: () => ({ running: [...active.values()].reduce((sum, ids) => sum + ids.size, 0), queued: queue.length }),
  };
}

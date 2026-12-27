import { spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';

type Answer = { cars: { pr: number }[]; skipped: { pr: number; why: string }[] };
type Job = { prs: readonly number[]; share: number; done: (result: Answer | undefined) => void };
type Slot = { child: ChildProcess; signature: string; job?: Job; timer?: ReturnType<typeof setTimeout>; id: number };

/** Persistent, bounded readers. Each slot handles one request at a time. */
export function resolveReaderPool(o: { timeoutMs: number; size: number; env?: NodeJS.ProcessEnv; entry?: string }) {
  const entry = o.entry ?? resolve(import.meta.dir, 'resolve-reader.ts');
  const versionFile = resolve(import.meta.dir, 'live.ts');
  const buildFiles = [entry, versionFile, resolve(import.meta.dir, 'plan.ts'), resolve(import.meta.dir, '../../cli/land-graph-cli.ts')];
  const signature = () => {
    try {
      return buildFiles.map(f => { const s = statSync(f); return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`; }).join('|');
    } catch { return ''; }
  };
  let nextId = 0, closed = false;
  const slots = new Set<Slot>();
  const stats = { started: 0, replaced: 0 };
  const queue: { job: Job; tries: number }[] = [];
  const drop = (slot: Slot) => {
    slots.delete(slot);
    stats.replaced++;
    if (slot.timer) clearTimeout(slot.timer);
    slot.job = undefined;
    slot.child.kill();
  };
  const fail = (slot: Slot) => {
    if (!slots.has(slot)) return;
    const job = slot.job;
    drop(slot);
    if (job) {
      const tries = attempts.get(job) ?? 0;
      // Retry once on a replacement; then return unreadable to the serve.
      if (!closed && tries === 1) queue.unshift({ job, tries });
      else job.done(undefined);
    }
    pump();
  };
  const attempts = new WeakMap<Job, number>();
  const start = (): Slot => {
    stats.started++;
    const child = spawn(process.execPath, [entry], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], ...(o.env ? { env: o.env } : {}) });
    const slot: Slot = { child, signature: signature(), id: 0 };
    slots.add(slot);
    child.on('error', () => fail(slot));
    child.on('exit', () => fail(slot));
    child.on('message', (raw: unknown) => {
      if (!slots.has(slot) || !slot.job) return;
      const m = raw as { id?: unknown; result?: Answer; error?: unknown };
      const job = slot.job;
      if (!m || m.id !== slot.id || m.error || !m.result || !Array.isArray(m.result.cars) || !Array.isArray(m.result.skipped)
        || !slot.signature || slot.signature !== signature()) return fail(slot);
      const rows = [...m.result.cars, ...m.result.skipped];
      if (rows.length !== job.prs.length || rows.some(row => !row || !job.prs.includes(row.pr))
        || new Set(rows.map(row => row.pr)).size !== job.prs.length
        || m.result.skipped.some(row => typeof row.why !== 'string' || !row.why)) return fail(slot);
      if (slot.timer) clearTimeout(slot.timer);
      slot.timer = undefined; slot.job = undefined;
      job.done(m.result);
      pump();
    });
    return slot;
  };
  function pump() {
    if (closed) return;
    while (queue.length) {
      let slot = [...slots].find(s => !s.job);
      if (slot && (!slot.signature || slot.signature !== signature())) { drop(slot); continue; }
      if (!slot && slots.size < o.size) slot = start();
      if (!slot) return;
      const item = queue.shift()!;
      attempts.set(item.job, item.tries + 1);
      slot.job = item.job;
      slot.id = ++nextId;
      const current = slot;
      slot.timer = setTimeout(() => fail(current), o.timeoutMs);
      try { slot.child.send({ id: slot.id, prs: item.job.prs, share: item.job.share }, error => { if (error) fail(current); }); }
      catch { fail(slot); }
    }
  }
  return {
    stats: () => ({ ...stats, pids: [...slots].flatMap(slot => slot.child.pid ? [slot.child.pid] : []) }),
    read(prs: readonly number[], share: number): Promise<Answer | undefined> {
      if (closed) return Promise.resolve(undefined);
      return new Promise(done => { queue.push({ job: { prs, share, done }, tries: 0 }); pump(); });
    },
    close() {
      closed = true;
      for (const { job } of queue.splice(0)) job.done(undefined);
      for (const slot of slots) { const job = slot.job; drop(slot); job?.done(undefined); }
    },
  };
}

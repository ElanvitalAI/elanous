import { closeSync, openSync, readSync, statSync, watch, watchFile, unwatchFile } from 'node:fs';
import { join } from 'node:path';
import { deskRoot } from '../gate-desk/paths.js';
import type { Wake } from './flow.js';

type Sources = {
  root: string; snapshot: string; green: string; interval: number; proofs?: string;
  heads(): ReadonlyMap<number, string | null> | null;
  job(key: string): { kind: string; params: Readonly<Record<string, string>> } | null;
};

// Subscribe from EOF. Startup gaps, rotated history and missing files belong to
// the ordinary backfill. Retain incomplete lines until the writer appends LF.
export function subscribe(s: Sources, push: (event: Wake) => void, error: (e: unknown) => void) {
  const stops: (() => void)[] = [];
  function changes(path: string, fn: () => void) {
    const read = () => { try { fn(); } catch (e) { error(e); } };
    watchFile(path, { interval: s.interval }, read);
    stops.push(() => unwatchFile(path, read));
  }
  function tail(path: string, row: (r: Record<string, unknown>) => void) {
    let last = statSync(path, { throwIfNoEntry: false });
    let pos = last?.size ?? 0;
    changes(path, () => {
      const next = statSync(path, { throwIfNoEntry: false });
      if (!next) return;
      if (next.ino !== last?.ino || next.size < pos) pos = 0;
      last = next;
      if (next.size <= pos) return;
      const fd = openSync(path, 'r');
      try {
        const buf = Buffer.alloc(next.size - pos);
        const bytes = readSync(fd, buf, 0, buf.length, pos);
        const end = buf.subarray(0, bytes).lastIndexOf(10) + 1;
        pos += end;
        for (const line of buf.toString('utf8', 0, end).split('\n')) {
          if (line) try { row(JSON.parse(line)); } catch (e) { error(e); }
        }
      } finally { closeSync(fd); }
    });
  }
  let previous = s.heads() ?? new Map();
  changes(s.snapshot, () => {
    const heads = s.heads();
    if (!heads) return;
    for (const [pr, head] of heads) {
      if (!previous.has(pr)) push({ kind: 'opened', pr });
      else if (previous.get(pr) !== head) push({ kind: 'head', pr });
    }
    previous = heads;
  });
  tail(join(s.root, 'land-graph/ledger.jsonl'), r => {
    if (r.mode === 'live' && !r.synthetic && typeof r.pr === 'number') push({ kind: 'ledger', pr: r.pr });
  });
  tail(join(deskRoot(s.root), 'events.jsonl'), r => {
    if (r.ev !== 'done' || typeof r.key !== 'string') return;
    const job = s.job(r.key);
    if (!job || !['pr-facts', 'sim-scene', 'pregate-light', 'e4-evidence'].includes(job.kind)) return;
    const { pr, cell } = job.params;
    push({ kind: job.kind === 'pr-facts' ? 'facts' : 'evidence', pr: Number(pr) || undefined, cell });
  });
  // GREEN-ONE-CELL-ON-RECORD: a reading of a cell's scene is the last thing its signature waits for.
  if (s.proofs) tail(s.proofs, r => { if (r.kind === 'reading' && typeof r.cell === 'string') push({ kind: 'evidence', cell: r.cell }); });
  // Pregate can also publish outside the desk.
  try {
    const watcher = watch(s.green, (_, name) => {
      const pr = Number(name?.split('-')[0]);
      if (pr > 0) push({ kind: 'evidence', pr });
    });
    watcher.on('error', error);
    stops.push(() => watcher.close());
  } catch (e) { error(e); }
  return () => stops.forEach(stop => stop());
}

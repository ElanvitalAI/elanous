// kit/fleet-conductor/close-queue — failure-record close requests that found the conductor's lock taken (FAILURE-CLOSE-WAITS-FOR-CONDUCTOR).
// S: closing a fixed failure record must also retire its recovery goal in the conductor's ledger under conductor.lock.
// C: a conductor tick holds that lock, so closeFailure failed with a refusal and a person had to repeat the command between ticks.
// Q: how does a close request wait without blocking or failing, and still refuse if the record changes before the next run?
// A: it is left here, one file per failure id with the record's snapshot; the next run (conductor harvest or inbox sweep) applies it under
//    conductor.lock if unchanged, or refuses it with the reason if the record changed in between.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Row } from './external-goal.js';

export interface CloseRequest {
  readonly id: string;
  readonly root: string;
  readonly at: string;
  readonly evidence: string;
  readonly expected: {
    readonly count: number;
    readonly observationRevision: number;
    readonly lastSeen?: number;
    readonly head?: string;
  };
}

const closeQueueDir = (dir: string): string => join(dir, 'close-queue');
let written = 0;
const nameOf = (id: string): string => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id)) throw Error('Invalid failure id');
  return `${id}~${String(Date.now()).padStart(15, '0')}-${String(++written).padStart(9, '0')}-${process.pid}.json`;
};
const stampOf = (file: string): string => file.slice(file.lastIndexOf('~'));
const read = (file: string): CloseRequest => {
  const r = JSON.parse(readFileSync(file, 'utf8')) as CloseRequest;
  if (!r || typeof r.id !== 'string' || typeof r.root !== 'string' || typeof r.evidence !== 'string' ||
      !Number.isFinite(Date.parse(r.at)) || typeof r.expected?.count !== 'number' || typeof r.expected?.observationRevision !== 'number')
    throw Error('not a close request');
  return r;
};
const files = (dir: string): string[] =>
  existsSync(closeQueueDir(dir)) ? readdirSync(closeQueueDir(dir)).filter(f => f.endsWith('.json')).map(f => join(closeQueueDir(dir), f)) : [];

export const closeQueueFiles = (dir: string): number => files(dir).length;

export function queueCloseRequest(dir: string, req: CloseRequest): void {
  const file = join(closeQueueDir(dir), nameOf(req.id));
  mkdirSync(closeQueueDir(dir), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(req));
  renameSync(tmp, file);
}

/** Under the conductor's lock: apply up to `max` pending close requests (oldest first, newest request per id wins). */
export function takeCloseQueue(
  dir: string,
  goals: Record<string, Row>,
  max: number,
  apply: (req: CloseRequest, goals: Record<string, Row>) => { ok: true } | { ok: false; why: string },
): { taken: string[]; refused: { id: string; why: string }[]; bad: string[]; settle(): void } {
  const bad: string[] = [], due = new Map<string, { at: string; req: CloseRequest; files: string[] }>();
  for (const file of files(dir).sort((a, b) => stampOf(a).localeCompare(stampOf(b)))) {
    try {
      const req = read(file), had = due.get(req.id);
      due.set(req.id, { at: had && had.at < req.at ? had.at : req.at, req, files: [...had?.files ?? [], file] });
    } catch { try { renameSync(file, file + '.bad'); bad.push(file); } catch { /* another process took it */ } }
  }
  const batch = [...due.values()].sort((a, b) => a.at.localeCompare(b.at) || a.req.id.localeCompare(b.req.id)).slice(0, max);
  const taken: string[] = [], refused: { id: string; why: string }[] = [];
  for (const { req } of batch) {
    try {
      const res = apply(req, goals);
      if (res.ok) taken.push(req.id);
      else refused.push({ id: req.id, why: res.why });
    } catch (error) { refused.push({ id: req.id, why: String(error).slice(0, 160) }); }
  }
  const settle = (): void => { for (const file of batch.flatMap(b => b.files)) rmSync(file, { force: true }); };
  return { taken, refused, bad, settle };
}

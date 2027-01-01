/** A private instance's run book. It retains the most recent 100 runs. */
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactSecrets } from '../../debug/secret-redaction.js';
import { teamRunOrgan } from '../team-run/events.js';
import type { UnionSpec } from './types.js';
import type { PatternRecord } from './run.js';

export interface BookRun {
  id: string; started: string; updated: string; status: 'broken off' | 'done' | 'failed' | 'cancelled';
  question: string; way: string; spec: UnionSpec; again?: string;
  members: { name: string; words: string }[]; record?: PatternRecord; final?: unknown; header?: string;
}
/** The original saved-run name remains available to callers from the first run-book API. */
export type SavedUnionRun = BookRun;

const directory = (root: string) => join(root, 'union-runs');
const runId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function path(root: string, id: string) {
  if (!runId.test(id)) throw new Error('Invalid run id');
  return join(directory(root), `${id}.json`);
}
export function openRun(root: string, id: string): BookRun {
  const entry = JSON.parse(readFileSync(path(root, id), 'utf8')) as BookRun;
  if (entry.id !== id || !entry.spec?.spec || typeof entry.status !== 'string') throw new Error('Invalid run file');
  return entry;
}
export function listRuns(root: string): BookRun[] {
  let files: string[];
  try { files = readdirSync(directory(root)); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return files.filter(f => /^[0-9a-f-]{36}\.json$/.test(f)).map(f => openRun(root, f.slice(0, -5)))
    .sort((a, b) => b.started.localeCompare(a.started) || b.id.localeCompare(a.id));
}
export function startRun(root: string, spec: UnionSpec, question = spec.spec.goal, again?: string, id: string = randomUUID()) {
  if (again) openRun(root, again);
  mkdirSync(directory(root), { recursive: true, mode: 0o700 });
  const now = new Date().toISOString();
  path(root, id); // refuses an id that is none
  let run: BookRun = { header: 'Last 100 runs are retained.', id, started: now, updated: now, status: 'broken off', question, way: spec.spec.topology.pattern, spec, ...(again ? { again } : {}), members: [] };
  const save = () => {
    run = redactSecrets(run);
    const dest = path(root, run.id), temp = `${dest}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(run, null, 2) + '\n', { mode: 0o600 });
    renameSync(temp, dest);
  };
  save();
  // Always retain this just-created run, even when several share a millisecond.
  for (const old of listRuns(root).filter(item => item.id !== run.id).slice(99)) {
    try { unlinkSync(path(root, old.id)); rmSync(join(directory(root), old.id), { recursive: true, force: true }); rmSync(join(root, 'organs', teamRunOrgan(old.id)), { recursive: true, force: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return {
    id: run.id,
    materialDirectory: join(directory(root), run.id),
    member(name: string, words: string) { run.members.push({ name, words }); run.updated = new Date().toISOString(); save(); },
    record(record: PatternRecord) { run.record = record; run.updated = new Date().toISOString(); save(); },
    finish(record: PatternRecord, final?: unknown) { run.record = record; run.final = final; run.status = record.endReason; run.updated = new Date().toISOString(); save(); },
  };
}

/** Compatibility entry point for the partial-run persistence API. */
export function startRunBook(root: string, spec: UnionSpec) {
  const run = startRun(root, spec);
  return {
    id: run.id,
    record(record: PatternRecord, finished = false) {
      if (finished) run.finish(record); else run.record(record);
    },
    member(name: string, words: string) { run.member(name, words); },
  };
}
export const openUnionRun = openRun;
export const listUnionRuns = listRuns;

// HARVEST-READS-AHEAD — ask the hosts before the ledger is held.
// S: the harvest asked one host after the other while it held `conductor.turn` (12-23 11:17: 147 s of one harvest were such questions).
// Q: how is a freed seat filled during that time, without harvesting a batch twice or judging it by an old answer?
// A: every host is asked at the same time, before the turn. In its turn the harvest reads the ledger again and takes an answer only for a row
//    that is still the one that was asked about; any other row is asked again there, as before.
import { readBatchOutcome, readBatchScript } from './batch-read.js';
import type { BatchRow, MissionRead } from './graph-nodes.js';

export type HostAnswer = { readonly status: number | null; readonly stdout?: string | null; readonly stderr?: string | null; readonly error?: unknown };
type BatchAnswer = ReturnType<typeof readBatchOutcome>;
/** What one row is asked, and the answer that belongs to that kind of question: the two never come apart. */
export type AheadSteps = { readonly kind: 'mission'; readonly steps: Generator<string, MissionRead, HostAnswer> }
  | { readonly kind: 'batch'; readonly steps: Generator<string, BatchAnswer, HostAnswer> };
export type AheadRead = { readonly of: string } & ({ readonly kind: 'mission'; readonly answer: MissionRead } | { readonly kind: 'batch'; readonly answer: BatchAnswer });

/** The row a question was about: the same batch on the same host, placed at the same time, with the same mission, and as far with its launch.
 *  A host asked while the body is still on its way answers «nothing here»; read after the launch, that said a running body was dead (12-28: 15 goals in one hour). */
const about = (b: BatchRow): string => JSON.stringify([b.id, b.host, b.at, b.state, b.missionId ?? null, b.executionPath ?? null, b.gateway === true, b.launching?.id ?? null]);
/** The answer read ahead for this row · undefined = none, or the row changed meanwhile: ask again. */
const fresh = (ahead: ReadonlyMap<string, AheadRead> | undefined, b: BatchRow): AheadRead | undefined => { const r = ahead?.get(b.id); return r?.of === about(b) ? r : undefined; };
export function missionAhead(ahead: ReadonlyMap<string, AheadRead> | undefined, b: BatchRow): MissionRead | undefined { const r = fresh(ahead, b); return r?.kind === 'mission' ? r.answer : undefined; }
export function batchAhead(ahead: ReadonlyMap<string, AheadRead> | undefined, b: BatchRow): BatchAnswer | undefined { const r = fresh(ahead, b); return r?.kind === 'batch' ? r.answer : undefined; }

export function* batchSteps(work: string, id: string): Generator<string, BatchAnswer, HostAnswer> { return readBatchOutcome(yield readBatchScript(work, id)); }
/** Answer the questions one after the other, here and now. */
export function driveRead<T>(steps: Generator<string, T, HostAnswer>, ask: (cmd: string) => HostAnswer): T {
  let at = steps.next();
  while (!at.done) at = steps.next(ask(at.value));
  return at.value;
}
async function driveAsync<T>(steps: Generator<string, T, HostAnswer>, ask: (cmd: string) => Promise<HostAnswer>): Promise<T> {
  let at = steps.next();
  while (!at.done) at = steps.next(await ask(at.value));
  return at.value;
}

/** Every host at once, at most `perHost` questions on one. After `budgetSec` nothing new is asked; what is missing is asked in the turn. */
export async function readAhead(rows: readonly BatchRow[], p: { readonly perHost: number; readonly budgetSec: number }, ask: (host: string, cmd: string) => Promise<HostAnswer>,
  steps: (b: BatchRow) => AheadSteps): Promise<Map<string, AheadRead>> {
  const out = new Map<string, AheadRead>(), until = Date.now() + p.budgetSec * 1000, hosts = new Map<string, BatchRow[]>();
  for (const b of rows) if (!b.launching) hosts.set(b.host, [...hosts.get(b.host) ?? [], b]);
  await Promise.all([...hosts].flatMap(([host, own]) => Array.from({ length: Math.min(p.perHost, own.length) }, async () => {
    for (let b = own.shift(); b && Date.now() < until; b = own.shift()) {
      const of = about(b), q = steps(b), inTime = (cmd: string) => Date.now() < until ? ask(host, cmd) : Promise.reject(new Error('out of time'));
      try { out.set(b.id, q.kind === 'mission' ? { of, kind: q.kind, answer: await driveAsync(q.steps, inTime) } : { of, kind: q.kind, answer: await driveAsync(q.steps, inTime) }); }
      catch { /* no answer: the harvest asks in its turn */ }
    }
  })));
  return out;
}

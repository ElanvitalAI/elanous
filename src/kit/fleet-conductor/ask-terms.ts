// ASKED-GOAL-TERMS. S: `eln harness ask <goal> --substrate fleet` puts one goal in the conductor's line and gives its number. C: a seat that
// divides a large piece of work wants the commit back without a pull request, a time limit of its own and a way to end one body, so it
// started bodies on servers by hand, and when five of those were cut on 12-24 no record said so. Q: what must the door take? A: these terms.
// Observation: `asked-goal-ended` events and the goal's row (`eln fleet goals --run <number>`). Decision: the asker's own terms, inside the
// policy's limit. Recovery: a stopped or unfinished body leaves its copy at HQ, and the row names that commit.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { loadRunLedger, runLedgerDir } from '../../self-implement/run-ledger.js';
import { queuedGoalWrites } from './goal-queue.js';
import type { Measures } from './measures.js';
import { hostPath, hostPathAbsolute, hostPathShell } from '../../worker/host-layout.js';

/** What an asker may set for one goal. */
export interface AskTerms { /** the commit comes back on its branch; no pull request, no next body */ readonly commitOnly?: true; /** this goal's own time limit */ readonly minutes?: number; /** no body cuts it into pieces */ readonly whole?: true; /** the board cells this goal measures */ readonly measures?: Measures }
export interface AskStop { readonly by: string; readonly why: string; readonly at: string }
export interface AskCommit { readonly head: string; readonly ref: string }

export function askTerms(o: { commitOnly?: boolean; minutes?: number; whole?: boolean; measures?: Measures }, minutesMax: number): { terms: AskTerms | null } | { refused: string } {
  if (o.minutes !== undefined && (!Number.isInteger(o.minutes) || !o.minutes || Math.abs(o.minutes) !== o.minutes || o.minutes > minutesMax)) return { refused: `--minutes takes a whole number from 1 to ${minutesMax}` };
  const terms: AskTerms = { ...(o.commitOnly ? { commitOnly: true as const } : {}), ...(o.minutes === undefined ? {} : { minutes: o.minutes }), ...(o.whole ? { whole: true as const } : {}), ...(o.measures ? { measures: o.measures } : {}) };
  return { terms: Object.keys(terms).length ? terms : null };
}

interface AskedRow { id: string; status: string; askRunId?: string; seat?: string; correlation?: string; host?: string; batch?: string; why?: string; progressAt?: string; pr?: number | null; terms?: AskTerms; stopAsked?: AskStop; commit?: AskCommit; ownLine?: number }
export const askedRow = <T extends { askRunId?: string }>(goals: Readonly<Record<string, T>>, runId: string): T | undefined => Object.values(goals).find(g => g.askRunId === runId);
/** One asked goal as its asker needs it. */
export function askedState(dir: string, runId: string, work: string): Record<string, unknown> | null {
  const known = askedRow((JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, AskedRow> }).goals, runId);
  // asked for while the conductor wrote: it waits in the line, and its number answers already
  const queued = known ? undefined : queuedGoalWrites(dir).flatMap(x => x.op === 'launch' ? [x.row as unknown as AskedRow] : []).find(x => x.askRunId === runId);
  const g = known ?? (queued && { ...queued, why: 'waits in the line for the conductor’s next round' });
  if (!g) return null;
  // the whole answer of the last body, as the harvest wrote it in the run ledger: a goal without a pull request hands its result back in these words
  const said = (loadRunLedger(runId, runLedgerDir(dirname(dirname(dir)))) ?? []).filter(e => e.event === 'fleet-result').at(-1)?.data.envelope as { state?: string; summary?: string; reply?: string } | undefined;
  return { runId, goal: g.id, status: g.status, ...(g.status !== 'placed' && g.ownLine ? { line: g.ownLine } : {}), server: g.host ?? null, folder: g.batch ? `${work}/${g.batch}` : null, lastProgressAt: g.progressAt ?? null, why: g.why ?? null,
    commit: g.commit ?? null, pr: g.pr ?? null, seat: g.seat ?? null, correlation: g.correlation ?? null, terms: g.terms ?? null, stopAsked: g.stopAsked ?? null, answer: said ? { state: said.state ?? null, summary: said.summary ?? null, reply: said.reply ?? null } : null };
}

/** On the server, in its work folder (elan-workdir.yaml host_layout): the file that ends the body of one goal. The body looks for it as often as
 *  for its cloud's notice. */
const workHere = (): string => hostPathAbsolute(hostPath('work', { owner: 'fleet' }));
export const askStopFile = (goalId: string, work = workHere()): string => join(work, '.asked-stop', `${goalId}.json`);
export function readAskStop(goalId: string, work = workHere()): { action: string; time: string } | null {
  try {
    const at = (JSON.parse(readFileSync(askStopFile(goalId, work), 'utf8')) as { at?: unknown }).at;
    return typeof at === 'string' && Number.isFinite(Date.parse(at)) ? { action: 'stop', time: at } : null;   // also a word that came before the body did: an ended ask never runs again
  } catch { return null; }
}

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
export interface AskStopIo { /** the work folder of the servers, as the policy writes it (`~/…`) */ readonly work: string; /** the row as it stands, read without the lock · undefined = this number is no goal of the fleet */ look(runId: string): AskedRow | undefined; /** into the conductor's line (goal-queue.ts) */ leave(w: QueuedStop): void; /** one write under the conductor's lock */ write<T>(fn: (ledger: { goals: Record<string, AskedRow> }) => T): { ok: true; value: T } | { ok: false; busy: string }; tell(host: string, script: string, input: string): boolean; now(): Date }
/** A stop that found the ledger taken. `told` = the server already has the word. */
export interface QueuedStop { readonly at: string; readonly id: string; readonly op: 'stop'; readonly run: string; readonly stop: AskStop; readonly told: boolean }
const WAITS = ['routed', 'written', 'verified', 'autopsy'];
/** Pure, on the ledger's row: who may, and what the stop does. `host` = a body runs there. */
function stopRow(g: AskedRow, stop: AskStop): { ok: boolean; detail: string; host?: string } {
  if (g.seat !== stop.by) return { ok: false, detail: `${g.seat ?? 'nobody by name'} asked for this goal; only that seat ends it` };
  if (WAITS.includes(g.status)) { g.stopAsked = stop; g.status = 'failed'; g.progressAt = stop.at; g.why = stoppedWords(stop); return { ok: true, detail: `${g.id} left the line before a body started` }; }
  if (g.status !== 'placed' || !g.host) return { ok: false, detail: `${g.id} is ${g.status}; nothing runs for it` };
  g.stopAsked = stop;
  return { ok: true, detail: '', host: g.host };
}
/** The word on the server of the body: the file it looks for (askStopFile). */
export function tellStop(io: Pick<AskStopIo, 'work' | 'tell'>, host: string, id: string, stop: AskStop): boolean {
  if (!SAFE.test(host) || !SAFE.test(id)) return false;
  const dir = hostPathShell(`${io.work}/.asked-stop`), file = hostPathShell(`${io.work}/.asked-stop/${id}.json`);
  return io.tell(host, `mkdir -p ${dir} && cat > ${file}.tmp && mv ${file}.tmp ${file}`, JSON.stringify(stop));
}
/** The conductor takes a stop out of its line. `host` = a body started meanwhile there and has not been told. */
export function applyQueuedStop(goals: Readonly<Record<string, AskedRow>>, w: QueuedStop): { host: string } | null {
  const g = goals[w.id];
  if (!g || g.askRunId !== w.run || g.stopAsked) return null;   // gone, asked anew under another number, or stopped already
  const did = stopRow(g, w.stop);
  return did.host && !w.told ? { host: did.host } : null;
}

/** End one asked goal: a waiting one is taken out of the line, a running one saves its work and ends. null = no goal has this number here. A round holds the ledger
 *  most of the time (12-30: 50 tries in half an hour found it taken), so the stop then waits in the conductor's own line, like a new goal (goal-queue.ts). */
export function stopAsked(io: AskStopIo, runId: string, by: string | undefined, why: string | undefined): { ok: boolean; detail: string } | null {
  const seen = io.look(runId);
  if (!seen) return null;   // also while the conductor writes: any other run is stopped by the door it always had
  if (!by || !why?.trim()) return { ok: false, detail: 'say who and why: --seat <seat> --reason <words>' };
  const stop: AskStop = { by, why: why.trim().slice(0, 300), at: io.now().toISOString() };
  const w = io.write(l => { const g = askedRow(l.goals, runId); return g ? { id: g.id, ...stopRow(g, stop) } : null; });
  if (!w.ok) {
    const g = { ...seen }, did = stopRow(g, stop);
    if (!did.ok) return did;
    if (seen.stopAsked) return { ok: true, detail: `${g.id} was asked to stop before` };
    const told = !!did.host && tellStop(io, did.host, g.id, stop);
    if (did.host && !told) return { ok: false, detail: `${did.host} did not take the word; nothing changed, ask again` };
    io.leave({ at: stop.at, id: g.id, op: 'stop', run: runId, stop, told });
    return { ok: true, detail: told ? `${g.id} on ${did.host} saves its work and ends; the conductor writes it down on its next pass` : `${g.id} leaves the line at the conductor's next round (${w.busy}); a body that starts before that is told to end` };
  }
  const v = w.value;
  if (!v || !v.host) return v && { ok: v.ok, detail: v.detail };
  if (tellStop(io, v.host, v.id, stop)) return { ok: true, detail: `${v.id} on ${v.host} saves its work and ends; the conductor writes it down on its next pass` };
  // Nobody told the body, so what ends it later is not this stop.
  const back = io.write(l => { const g = askedRow(l.goals, runId); if (g?.stopAsked?.at === stop.at && g.status === 'placed') delete g.stopAsked; });
  return { ok: false, detail: `${v.host} did not take the word; ${back.ok ? 'nothing changed' : 'the goal is still marked'}, ask again` };
}
export const stoppedWords = (s: AskStop): string => `stopped by ${s.by}: ${s.why}`;
export const sshTell = (argv: readonly string[], timeoutSec: number) => (host: string, script: string, input: string): boolean => {
  const [cmd, ...args] = argv;
  return spawnSync(cmd!, [...args, host, script], { input, encoding: 'utf8', timeout: timeoutSec * 1000 }).status === 0;
};

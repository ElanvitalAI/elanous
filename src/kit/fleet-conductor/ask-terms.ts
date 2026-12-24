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

interface AskedRow { id: string; status: string; askRunId?: string; seat?: string; correlation?: string; host?: string; batch?: string; why?: string; progressAt?: string; pr?: number | null; terms?: AskTerms; stopAsked?: AskStop; commit?: AskCommit }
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
  return { runId, goal: g.id, status: g.status, server: g.host ?? null, folder: g.batch ? `${work}/${g.batch}` : null, lastProgressAt: g.progressAt ?? null, why: g.why ?? null,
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
export interface AskStopIo { /** the work folder of the servers, as the policy writes it (`~/…`) */ readonly work: string; /** read without the lock: is this number a goal of the fleet at all? */ knows(runId: string): boolean; /** one write under the conductor's lock */ write<T>(fn: (ledger: { goals: Record<string, AskedRow> }) => T): { ok: true; value: T } | { ok: false; busy: string }; tell(host: string, script: string, input: string): boolean; now(): Date }
/** End one asked goal: a waiting one is taken out of the line, a running one saves its work and ends. null = no goal has this number here. */
export function stopAsked(io: AskStopIo, runId: string, by: string | undefined, why: string | undefined): { ok: boolean; detail: string } | null {
  if (!io.knows(runId)) return null;   // also while the conductor writes: any other run is stopped by the door it always had
  let known = false;
  const w = io.write(l => {
    const g = askedRow(l.goals, runId);
    if (!g) return null;
    known = true;
    if (!by || !why?.trim()) return { ok: false, detail: 'say who and why: --seat <seat> --reason <words>' };
    if (g.seat !== by) return { ok: false, detail: `${g.seat ?? 'nobody by name'} asked for this goal; only that seat ends it` };
    const stop: AskStop = { by, why: why.trim().slice(0, 300), at: io.now().toISOString() };
    if (['routed', 'written', 'verified', 'autopsy'].includes(g.status)) { g.stopAsked = stop; g.status = 'failed'; g.progressAt = stop.at; g.why = stoppedWords(stop); return { ok: true, detail: `${g.id} left the line before a body started` }; }
    if (g.status !== 'placed' || !g.host) return { ok: false, detail: `${g.id} is ${g.status}; nothing runs for it` };
    g.stopAsked = stop;
    return { ok: true, detail: '', host: g.host, id: g.id, stop };
  });
  if (!w.ok) return { ok: false, detail: `the conductor is writing (${w.busy}); nothing changed, ask again in a minute` };
  if (!known || !w.value) return null;
  const v = w.value;
  if (!('host' in v) || !v.host) return v;
  if (!SAFE.test(v.host) || !SAFE.test(v.id)) return { ok: false, detail: 'the server or goal name is not one this door sends to' };
  const dir = hostPathShell(`${io.work}/.asked-stop`), file = hostPathShell(`${io.work}/.asked-stop/${v.id}.json`);
  if (io.tell(v.host, `mkdir -p ${dir} && cat > ${file}.tmp && mv ${file}.tmp ${file}`, JSON.stringify(v.stop)))
    return { ok: true, detail: `${v.id} on ${v.host} saves its work and ends; the conductor writes it down on its next pass` };
  // Nobody told the body, so what ends it later is not this stop.
  const back = io.write(l => { const g = askedRow(l.goals, runId); if (g?.stopAsked?.at === v.stop!.at && g.status === 'placed') delete g.stopAsked; });
  return { ok: false, detail: `${v.host} did not take the word; ${back.ok ? 'nothing changed' : 'the goal is still marked'}, ask again` };
}
export const stoppedWords = (s: AskStop): string => `stopped by ${s.by}: ${s.why}`;
export const sshTell = (argv: readonly string[], timeoutSec: number) => (host: string, script: string, input: string): boolean => {
  const [cmd, ...args] = argv;
  return spawnSync(cmd!, [...args, host, script], { input, encoding: 'utf8', timeout: timeoutSec * 1000 }).status === 0;
};

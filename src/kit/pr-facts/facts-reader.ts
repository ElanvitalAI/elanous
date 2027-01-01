/**
 * JUDGE-TICK-SIDE-WORK-OUTSIDE — the judge's read of missing pull request facts runs outside its tick.
 *
 * S: 12-23 06:47–07:48 KST — the read signed nothing and held the tick for 251, 254 and 281 seconds, three ticks in a row.
 * A: the tick writes the ordered list (`wanted.json`) and starts one short process (`eln loop butler facts`). That process takes the
 *    reader's own lock, reads the list with the same limits and locks as before, and ends. SQLite frees the lock when a process dies.
 * 세 얼굴: 관측 = `<home>/facts-reader/last-tick.json`, shown in the next tick report as `factsReader` / 판단 근거 = the tick's list /
 *          수복과 인계 = a reader that is busy or dies changes nothing: the newest list waits for the next start.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { writeTickRecord } from '../tick-clock/progress.js';
import { readHeldTick, runLockedTick, type TickSkip } from '../tick-lock/locked-tick.js';
import type { InstallProbe } from '../serve-upgrade-watch/index.js';

export interface FactsWanted { readonly version: string; readonly prs: readonly number[]; readonly at: string }
/** Written after every pass: a read of half an hour that says nothing looks like one that stands still (12-25). */
export interface FactsReading { readonly at: string; readonly read: number; readonly of: number }
export type FactsReadReport = { at: string; asked?: number; published?: number; ms?: number; error?: string };

/** The reader's reason to stop: its own code is no longer the installed one. */
export const OTHER_BUILD = 'another build is installed';

const homeOf = (butlerHome: string) => join(butlerHome, 'facts-reader');
type Queue = FactsWanted & { revision?: number; published?: Record<string, number> };
const readJson = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; } };

function updateQueue<T>(home: string, update: (queue: Queue | null) => { queue: Queue; value: T }): T {
  mkdirSync(home, { recursive: true });
  const db = new Database(join(home, 'wanted-lock.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 10000'); // not-policy: short queue writes only
    db.exec('BEGIN IMMEDIATE');
    const result = update(readJson<Queue>(join(home, 'wanted.json')));
    writeTickRecord(join(home, 'wanted.json'), result.queue);
    db.exec('COMMIT');
    return result.value;
  } finally { db.close(); }
}

/** A turn records which publications it could have seen before collecting. */
export function factsQueueRevision(butlerHome: string): number {
  return readJson<Queue>(join(homeOf(butlerHome), 'wanted.json'))?.revision ?? 0;
}

/** The tick's side: publish the list, start a reader when there is something to read, return what the reader before this one reported. */
export function handOffFacts(butlerHome: string, wanted: FactsWanted, start: () => void, options: { partial?: boolean; since?: number } = {}): { wanted: number; last: FactsReadReport | null; reading?: FactsReading; startError?: string } {
  const home = homeOf(butlerHome), last = readJson<FactsReadReport>(join(home, 'last-tick.json')), said = readJson<FactsReading>(join(home, 'reading.json')), reading = said && said.at > (last?.at ?? '') && readHeldTick(home, Date.now()) ? { reading: said } : {};
  mkdirSync(home, { recursive: true });
  const count = updateQueue(home, previous => {
    const same = previous?.version === wanted.version;
    const published = same ? previous.published ?? {} : {};
    const incoming = wanted.prs.filter(pr => options.since === undefined || (published[String(pr)] ?? 0) <= options.since);
    const prs = [...new Set([...incoming, ...(options.partial && same ? previous.prs : [])])];
    return { queue: { ...wanted, prs, revision: previous?.revision ?? 0, published }, value: prs.length };
  });
  if (!count) return { wanted: 0, last };
  try { start(); return { wanted: count, last, ...reading }; }
  catch (e) { return { wanted: count, last, ...reading, startError: String(e) }; }
}

/** The reader starts right after the round collected: the PRs without facts, those of cells with a proof first. It used to start in the last step,
 *  so rounds that were cut before their end left 2,200 PRs unread (12-29 00:43–02:04). The last step still writes the exact order.
 *  `tried` = when a PR was last read in vain: it goes behind the ones not tried since (12-28 23:58–00:28: 58 PRs were asked in every pass
 *  and none was read; in front of a list that is made anew each round they would hold back the rest). */
export function readFirst(cells: readonly { readonly status: string; readonly evidence?: string | null }[], unread: ReadonlySet<number>, refs: (evidence: string) => readonly number[],
  tried: Readonly<Record<string, number>> = {}): number[] {
  const waiting = cells.filter(c => c.status === 'yellow' && c.evidence);
  const proven = waiting.filter(c => /^E4 .*\brc 0\b/mu.test(c.evidence!));
  return [...new Set([...proven, ...waiting].flatMap(c => refs(c.evidence!)).filter(pr => unread.has(pr)))]
    .sort((a, b) => (tried[a] ?? 0) - (tried[b] ?? 0)); // stable: the order above among equals
}

/** What the reader wrote about PRs it could not read. No record = none tried. */
export const triedFacts = (butlerHome: string): Record<string, number> => readJson<Record<string, number>>(join(butlerHome, 'facts-tried.json')) ?? {};

/** The reader's side: passes over the newest list until it is read, a pass reads nothing, or `totalMs` is over (absent = one pass).
 *  12-23: one pass per tick read 180 of 1,421 PRs, and the reader then slept until the next tick. A second reader is refused by the lock. */
export async function readWantedFacts(butlerHome: string, read: (wanted: FactsWanted) => { asked: number; published: number; completed?: readonly number[]; more?: boolean }, totalMs = 0, probe?: InstallProbe): Promise<FactsReadReport | TickSkip> {
  const home = homeOf(butlerHome);
  return runLockedTick<FactsReadReport>(home, async () => {
    const newest = () => readJson<FactsWanted>(join(home, 'wanted.json')), started = Date.now();
    let wanted = newest(), asked = 0, published = 0;
    const at = () => new Date().toISOString();
    if (!wanted?.prs?.length) return { at: at(), asked: 0, published: 0, ms: 0 };
    try {
      while (wanted?.prs.length) {
        let installed: ReturnType<InstallProbe['installed']>;
        try { installed = probe?.installed(); } catch { installed = undefined; }
        if (probe?.running.commit && installed?.commit && probe.running.id !== installed.id)
          return { at: at(), asked, published, ms: Date.now() - started, error: OTHER_BUILD };
        const pass = read(wanted);
        asked = Math.max(asked, published + pass.asked); published += pass.published;
        if (pass.completed?.length) updateQueue(home, current => {
          if (!current || current.version !== wanted!.version) return { queue: current ?? wanted!, value: undefined };
          const revision = (current.revision ?? 0) + 1, done = new Set(pass.completed);
          const marks = { ...(current.published ?? {}) };
          for (const pr of done) marks[String(pr)] = revision;
          return { queue: { ...current, revision, published: marks, prs: current.prs.filter(pr => !done.has(pr)) }, value: undefined };
        });
        writeTickRecord(join(home, 'reading.json'), { at: at(), read: published, of: asked } satisfies FactsReading);
        if ((!pass.published && !pass.more) || Date.now() - started >= totalMs) break; // `more` = PRs behind this part of the list that no pass has tried
        if (!pass.completed && pass.published >= pass.asked) break;
        wanted = newest();
      }
      return { at: at(), asked, published, ms: Date.now() - started };
    } catch (e) { return { at: at(), error: String(e), ms: Date.now() - started, ...(published ? { asked, published } : {}) }; }
  });
}

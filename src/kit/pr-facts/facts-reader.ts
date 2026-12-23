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
import { join } from 'node:path';
import { writeTickRecord } from '../tick-clock/progress.js';
import { runLockedTick, type TickSkip } from '../tick-lock/locked-tick.js';

export interface FactsWanted { readonly version: string; readonly prs: readonly number[]; readonly at: string }
export type FactsReadReport = { at: string; asked?: number; published?: number; ms?: number; error?: string };

const homeOf = (butlerHome: string) => join(butlerHome, 'facts-reader');
const readJson = <T>(file: string): T | null => { try { return JSON.parse(readFileSync(file, 'utf8')) as T; } catch { return null; } };

/** The tick's side: publish the list, start a reader when there is something to read, return what the reader before this one reported. */
export function handOffFacts(butlerHome: string, wanted: FactsWanted, start: () => void): { wanted: number; last: FactsReadReport | null; startError?: string } {
  const home = homeOf(butlerHome), last = readJson<FactsReadReport>(join(home, 'last-tick.json'));
  mkdirSync(home, { recursive: true });
  writeTickRecord(join(home, 'wanted.json'), wanted);
  if (!wanted.prs.length) return { wanted: 0, last };
  try { start(); return { wanted: wanted.prs.length, last }; }
  catch (e) { return { wanted: wanted.prs.length, last, startError: String(e) }; }
}

/** The reader's side: passes over the newest list until it is read, a pass reads nothing, or `totalMs` is over (absent = one pass).
 *  12-23: one pass per tick read 180 of 1,421 PRs, and the reader then slept until the next tick. A second reader is refused by the lock. */
export async function readWantedFacts(butlerHome: string, read: (wanted: FactsWanted) => { asked: number; published: number }, totalMs = 0): Promise<FactsReadReport | TickSkip> {
  const home = homeOf(butlerHome);
  return runLockedTick<FactsReadReport>(home, async () => {
    const newest = () => readJson<FactsWanted>(join(home, 'wanted.json')), started = Date.now();
    let wanted = newest(), asked = 0, published = 0;
    const at = () => new Date().toISOString();
    if (!wanted?.prs?.length) return { at: at(), asked: 0, published: 0, ms: 0 };
    try {
      while (wanted?.prs.length) {
        const pass = read(wanted);
        asked = Math.max(asked, published + pass.asked); published += pass.published;
        if (!pass.published || pass.published >= pass.asked || Date.now() - started >= totalMs) break;
        wanted = newest();
      }
      return { at: at(), asked, published, ms: Date.now() - started };
    } catch (e) { return { at: at(), error: String(e), ms: Date.now() - started, ...(published ? { asked, published } : {}) }; }
  });
}

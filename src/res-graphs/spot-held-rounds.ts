// One spot that cannot leave must not take every turn of the guardian (12-24 19:38 to 12-25 20:05 KST: 168 decisions in a row chose the same
// held spot, and no other machine was started or returned). A host asked `heldTries` times in a row rests, and rounds that finish nothing are told.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../kit/homeostasis/ledger.js';

export interface HeldRounds { hosts: Record<string, { n: number; at: string; why?: string }>; openSince?: string; lastTry?: string; told?: string }
export interface HeldLimits { heldTries: number; againMin: number; stallNoticeMin: number }
export interface Round { finished: boolean; ended?: readonly string[]; held?: Readonly<Record<string, string>> }

const minutes = (now: Date, at?: string) => at ? (+now - Date.parse(at)) / 60_000 : Infinity;
const file = (dir: string) => join(dir, 'held-rounds.json');
export function readHeldRounds(dir: string): HeldRounds {
  try { const r = JSON.parse(readFileSync(file(dir), 'utf8')) as HeldRounds; return r && typeof r.hosts === 'object' && r.hosts ? r : { hosts: {} }; } catch { return { hosts: {} }; }
}
export const writeHeldRounds = (dir: string, r: HeldRounds): void => writeJsonAtomic(file(dir), r);

/** Why this host is not asked this round, or null. After `againMin` it gets one try again. */
export function restsNow(r: HeldRounds, host: string, now: Date, p: HeldLimits): string | null {
  const h = r.hosts[host];
  return h && h.n >= p.heldTries && minutes(now, h.at) < p.againMin ? `Held ${h.n} times in a row (${h.why ?? 'no reason given'}): the next try is ${p.againMin} min after the last` : null;
}

/** Takes one round that wanted to start or return a machine. `stuck` = hosts that reached the limit now · `stalled` = minutes without one finished round. */
export function noteRound(r: HeldRounds, round: Round, now: Date, p: HeldLimits): { next: HeldRounds; stuck: string[]; stalled: number | null } {
  const hosts = Object.fromEntries(Object.entries(r.hosts).filter(([h, v]) => !round.ended?.includes(h) && minutes(now, v.at) < p.againMin * (p.heldTries + 1)));
  const stuck: string[] = [];
  for (const [host, why] of Object.entries(round.held ?? {})) {
    const n = (hosts[host]?.n ?? 0) + 1;
    hosts[host] = { n, at: now.toISOString(), why };
    if (n === p.heldTries) stuck.push(host);
  }
  if (round.finished) return { next: { hosts }, stuck, stalled: null };
  // A pause as long as the alarm means nothing was wanted in between: the clock starts again.
  const openSince = r.openSince && minutes(now, r.lastTry) < p.stallNoticeMin ? r.openSince : now.toISOString();
  const told = openSince === r.openSince ? r.told : undefined, min = minutes(now, openSince), tell = !told && min >= p.stallNoticeMin;
  return { next: { hosts, openSince, lastTry: now.toISOString(), ...(tell ? { told: now.toISOString() } : told ? { told } : {}) }, stuck, stalled: tell ? Math.round(min) : null };
}

// kit/elan-organ/lever-pulls — ONE count of a coordinator's lever pulls in the last hour, over BOTH doors that pull it (#47378 r1 m1):
// the TC-row hook (rx-sub-hook · <state>/elan/rx-levers/<ACTOR>.jsonl) and the own-breach door (self-breach-act ·
// <state>/elan/self-breach/<ACTOR>.jsonl). Both doors cap a lever by the SAME authority per_hour_max, so both read this one function —
// a lever is never pulled 2 × per_hour_max in an hour because two doors counted only their own log.
// A torn line counts as one pull in either log (an unreadable log never frees room).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HOUR_MS = 3_600_000; // not-policy: «per hour» = 60 min
export const leverLogPath = (stateRoot: string, actor: string): string => join(stateRoot, 'elan', 'rx-levers', `${actor.toUpperCase()}.jsonl`);
export const selfBreachLogPath = (stateRoot: string, actor: string): string => join(stateRoot, 'elan', 'self-breach', `${actor.toUpperCase()}.jsonl`);

function count(path: string, lever: string, nowMs: number): { n: number; lastAt: string | null } {
  if (!existsSync(path)) return { n: 0, lastAt: null };
  let n = 0; let lastAt: string | null = null;
  for (const l of readFileSync(path, 'utf8').split('\n')) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l) as { at?: string; lever?: string; result?: string };
      if (r.lever !== lever || r.result !== 'pulled' || !r.at) continue;
      const t = Date.parse(r.at);
      if (nowMs - t < HOUR_MS && t <= nowMs) n += 1;
      if (!lastAt || r.at > lastAt) lastAt = r.at;
    } catch { n += 1; }
  }
  return { n, lastAt };
}

/** The lever's pulls in the last hour by each door ⊕ the newest pull time of each. */
export function leverPullsInHour(stateRoot: string, actor: string, lever: string, nowMs: number): { rx: number; self: number; rxLastAt: string | null; selfLastAt: string | null } {
  const a = count(leverLogPath(stateRoot, actor), lever, nowMs);
  const b = count(selfBreachLogPath(stateRoot, actor), lever, nowMs);
  return { rx: a.n, self: b.n, rxLastAt: a.lastAt, selfLastAt: b.lastAt };
}

import { formerTitles, organId } from '../../loop-agent/organ-id.js';
// kit/elan-organ/lever-pulls — ONE count of a coordinator's lever pulls in the last hour, over BOTH doors that pull it (#47378 r1 m1):
// the TC-row hook (rx-sub-hook · <state>/elan/rx-levers/<ACTOR>.jsonl) and the own-breach door (self-breach-act ·
// <state>/elan/self-breach/<ACTOR>.jsonl). Both doors cap a lever by the SAME authority per_hour_max, so both read this one function —
// a lever is never pulled 2 × per_hour_max in an hour because two doors counted only their own log.
// A torn line counts as one pull in either log (an unreadable log never frees room).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const HOUR_MS = 3_600_000; // not-policy: «per hour» = 60 min
export const leverLogPath = (stateRoot: string, actor: string): string => join(stateRoot, 'elan', 'rx-levers', `${organId(actor)}.jsonl`);
export const selfBreachLogPath = (stateRoot: string, actor: string): string => join(stateRoot, 'elan', 'self-breach', `${organId(actor)}.jsonl`);

// Read the lead first, then historical worker ledgers. Display aliases never owned a ledger.
export function leverHistory(root: string, actor: string, door: 'rx-levers' | 'self-breach'): string[] {
  return formerTitles(actor)
    .filter((id, i) => i === 0 || existsSync(join(import.meta.dir, '../../../graphs/loop-agents', id.toLowerCase(), 'agent.yaml')))
    .map(id => join(root, 'elan', door, id + '.jsonl'));
}

/** How many times in a row the lever has failed in the TC-row hook for the rows `of` names, since it last worked for one of them, and when it
 *  last failed. Counted per cause: a lever that did not help one jam can still be the right one for another. */
export function leverFailsInRow(stateRoot: string, actor: string, lever: string, of: (rx: string) => boolean): { n: number; lastAt: string | null } {
  const rows = leverHistory(stateRoot, actor, 'rx-levers').filter(path => existsSync(path)).flatMap(path => readFileSync(path, 'utf8').split('\n')).flatMap(line => {
    try { const r = JSON.parse(line) as { at: string; rx?: string; lever?: string; result?: string }; return r.lever === lever && of(r.rx ?? '') && (r.result === 'failed' || r.result === 'pulled') ? [r] : []; }
    catch { return []; } // a torn line is neither a failure nor a success
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let lastPulled = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.result === 'pulled') { lastPulled = i; break; }
  const failed = rows.slice(lastPulled + 1);
  return { n: failed.length, lastAt: failed.at(-1)?.at ?? null };
}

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
  const total = (door: 'rx-levers' | 'self-breach') => leverHistory(stateRoot, actor, door)
    .map(path => count(path, lever, nowMs)).reduce((a, b) => ({
      n: a.n + b.n, lastAt: (a.lastAt ?? '') > (b.lastAt ?? '') ? a.lastAt : b.lastAt,
    }));
  const a = total('rx-levers');
  const b = total('self-breach');
  return { rx: a.n, self: b.n, rxLastAt: a.lastAt, selfLastAt: b.lastAt };
}

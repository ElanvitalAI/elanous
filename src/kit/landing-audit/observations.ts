// Observe main's first-parent history and hold provenance; never infer zero from an unreadable source.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';
import { liveOutput, type OutputIo } from '../stage-capacity/output.js';
import type { ActRow, AuditPolicy, AuditRow } from './index.js';

export function mainLandRates(now: number, p: AuditPolicy, io: Pick<OutputIo, 'git'> = liveOutput): AuditRow['landsPerHour'] {
  const paths = (parse(readFileSync(join(policiesDir(), 'land-attribution.yaml'), 'utf8')) as { paths: { train: string; direct: string } }).paths;
  const from = now - 3_600_000; // not-policy: per-hour unit
  const log = io.git(['log', '--first-parent', '--format=%x1e%H%x1f%cI%x1f%s%x1f%b',
    `--since=${new Date(from).toISOString()}`, `--until=${new Date(now).toISOString()}`, p.main_ref!], p.act_timeout_ms);
  if (log === null) return null;
  const rates = { total: 0, train: 0, hand: 0, unknown: 0 };
  const seen = new Set<string>();
  for (const record of log.split('\x1e')) {
    if (!record.trim()) continue;
    const [sha, date, subject, body = ''] = record.split('\x1f');
    const at = Date.parse(date ?? '');
    if (!sha || !Number.isFinite(at) || subject === undefined) return null;
    if (at < from || at >= now || seen.has(sha)) continue;
    seen.add(sha);
    // Only PR landings: exclude direct maintenance commits on main.
    if (!/\(#\d+\)\s*$|^Merge pull request #\d+\b/u.test(subject)) continue;
    rates.total++;
    const lanes = [...new Set([...body.matchAll(/^Land-Path:[ \t]*(\S+)[ \t]*$/gmu)].map(m => m[1]))];
    if (lanes.length === 1 && lanes[0] === paths.train) rates.train++;
    else if (lanes.length === 1 && lanes[0] === paths.direct) rates.hand++;
    else rates.unknown++;
  }
  return rates;
}

/** One message per setter per day, naming how many of its holds are old and the oldest few; this never clears a hold itself.
 *  (One message per hold would have been 778 messages at the first audit of 2026-12-30: 644 to one seat.) */
export function oldHoldActs(root: string, now: number, p: AuditPolicy, prev: readonly AuditRow[]): ActRow[] {
  let holds: Record<string, { by: string; at: string; reason: string }>;
  try { holds = JSON.parse(readFileSync(join(root, 'land-graph', 'holds.json'), 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error(`hold provenance unreadable: ${String(error)}`);
  }
  const argv = p.acts['hold-owner-request'];
  if (!argv || p.hold_age_min === undefined) return [];
  const day = new Date(now).toISOString().slice(0, 10); // not-policy: the date part of an ISO time
  const old = new Map<string, { pr: number; at: number }[]>();
  for (const [pr, h] of Object.entries(holds)) {
    const at = Date.parse(h?.at);
    if (!Number.isSafeInteger(Number(pr)) || Number(pr) <= 0 || !h?.by || !Number.isFinite(at) || (now - at) / 60_000 < p.hold_age_min) continue; // not-policy: unit conversion
    old.set(h.by, [...(old.get(h.by) ?? []), { pr: Number(pr), at }]);
  }
  return [...old].flatMap(([owner, list]) => {
    if (prev.some(row => row.acts.some(a => a.act === 'hold-owner-request' && a.head === day && a.owner === owner && a.rc === 0))) return [];
    list.sort((a, b) => a.at - b.at || a.pr - b.pr);
    const values: Record<string, string> = { from: p.from, owner, pr: String(list[0]!.pr), head: day, count: String(list.length),
      age: String(p.hold_age_min), list: list.slice(0, p.hold_list_max ?? 1).map(h => `#${h.pr}`).join(' ') };
    return [{ class: 'skipped:hold', act: 'hold-owner-request', pr: list[0]!.pr, head: day, host: null, owner,
      argv: argv.map(a => a.replace(/\{([a-z0-9_]+)\}/gu, (m, k: string) => values[k] ?? m)) }];
  });
}

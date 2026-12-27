import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { isReadyRow } from '../../land-graph/lane-order.js';
import type { LedgerRow } from '../../land-graph/land-graph.js';
import { lastTick } from '../../land-graph/smart-merge/head-move-clock.js';
import { loadSmartMergeGraphPolicy } from '../../land-graph/smart-merge/live.js';
import { opsNumber } from '../ops-values/reader.js';
import { appendStage, type StageRow } from './index.js';
import { projectRail, readRailRows, RAIL_STAGE, type RailIo } from './rail.js';

export type CheckVerdict = 'good' | 'bad' | 'nothing-ready' | 'not-measured' | 'replaced';
export interface InstallChecks {
  install: string; sha: string; before: number | null; after: number | null;
  landed: number | null; allLanded: number | null; closed: number | null; landing: CheckVerdict; clash: CheckVerdict;
  landingReason?: string; clashReason?: string;
}
interface Baseline { install: string; sha: string; before: number | null }
interface Evidence { after: number | null; landed: number | null; allLanded: number | null; closed: number | null; ready: boolean | null; refusal: string | null }

export function judgeInstallChecks(base: Baseline, e: Evidence, dropPercent: number, replaced = false): InstallChecks {
  const row: InstallChecks = { ...base, after: e.after, landed: e.landed, allLanded: e.allLanded, closed: e.closed, landing: 'not-measured', clash: 'not-measured' };
  if (replaced) return { ...row, landing: 'replaced', clash: 'replaced' };
  if (e.landed !== null) {
    if (e.landed > 0) row.landing = 'good';
    else if (e.ready === false) row.landing = 'nothing-ready';
    else if (e.ready === true) { row.landing = 'bad'; row.landingReason = `No system landing; last refusal: ${e.refusal ?? 'not recorded'}`; }
  }
  if (base.before !== null && e.after !== null) {
    const drop = base.before - e.after;
    if (drop <= 0 || base.before === 0 || drop * 100 <= base.before * dropPercent) row.clash = 'good';
    else if (e.allLanded !== null && e.closed !== null) {
      row.clash = (e.allLanded + e.closed) * 2 < drop ? 'bad' : 'good';
      if (row.clash === 'bad') row.clashReason = `Clash line fell ${base.before} to ${e.after}; ${e.allLanded} landed and ${e.closed} closed`;
    }
  }
  return row;
}

/** The length the clock of the clashes last read itself. While all its places are taken it reads no list and repeats the number, so the age is that of
 *  the list, not of the turn: before an install at most the check time, after it any list read since. */
export function clashCount(root: string, now: number, notBefore = now - opsNumber('rail-install.yaml#check_minutes', root) * 60_000): number | null {
  const t = lastTick(root), at = Date.parse(t?.listAt ?? '');
  return t && at >= notBefore && at <= now && Number.isSafeInteger(t.waiting) && t.waiting >= 0 ? t.waiting : null;
}

export function beginInstallChecks(root: string, install: string, sha: string, now: Date): boolean {
  const baseline: Baseline = { install, sha, before: clashCount(root, +now) };
  return appendStage(root, { stage: RAIL_STAGE, id: `install-check-start-${install}`, phase: 'event', at: now.toISOString(), actor: 'STAGE-LEDGER', reason: 'before install checks', path: 'rail', subject: install, meta: { installChecksStart: baseline } });
}

/** A decision is evidence only while the same head keeps its ready decision. */
export function readyForWindow(rows: readonly LedgerRow[], from: number, to: number, maxGap = to - from): boolean | null {
  const relevant = rows.filter(r => !r.synthetic && r.mode === 'live' && ['decision', 'landed', 'refused', 'not-seen'].includes(r.event)
    && Number.isFinite(Date.parse(r.at)) && Date.parse(r.at) <= to).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const before = relevant.filter(r => Date.parse(r.at) <= from), during = relevant.filter(r => Date.parse(r.at) > from);
  const first = before.filter(r => r.event === 'decision').at(-1);
  const decisions = during.filter(r => r.event === 'decision');
  const lastBefore = new Map(before.map(r => [r.pr, r] as const));
  if (!first || !decisions.length || [...lastBefore.values()].some(r => r.event === 'not-seen') || during.some(r => r.event === 'not-seen')) return null;
  const checkpoints = [Date.parse(first.at), ...decisions.map(r => Date.parse(r.at)), to];
  if (checkpoints.slice(1).some((t, i) => t - checkpoints[i]! > maxGap)) return null;
  const ready = new Map<number, LedgerRow>();
  for (const r of before) { if (isReadyRow(r)) ready.set(r.pr, r); else ready.delete(r.pr); }
  const initiallyReady = [...ready.values()];
  const continuous = initiallyReady.some(initial => {
    const updates = during.filter(r => r.pr === initial.pr);
    if (!updates.length || Date.parse(initial.at) < from - maxGap || updates.some(r => !isReadyRow(r) || r.head !== initial.head)) return false;
    const times = [Date.parse(initial.at), ...updates.map(r => Date.parse(r.at)), to];
    return times.slice(1).every((t, i) => t - times[i]! <= maxGap);
  });
  if (continuous) return true;
  if (initiallyReady.length || during.some(isReadyRow)) return null;
  return false;
}

/** Asked by the time of closing: the plain list is in order of opening, and an old pull request can be closed today. */
export function closedInWindow(from: number, to: number, gh: typeof runGhCliWithResult = runGhCliWithResult): number | null {
  try {
    const day = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/u, 'Z');
    const r = gh(['pr', 'list', '--state', 'closed', '--search', `is:unmerged closed:${day(from)}..${day(to)}`, '--limit', String(CLOSED_LIMIT), '--json', 'number'], { timeoutMs: 10_000 });
    if (!r.ok || r.maybeTruncated) return null;
    const rows = JSON.parse(r.stdout.toString()) as unknown[];
    return Array.isArray(rows) && rows.length < CLOSED_LIMIT ? rows.length : null;
  } catch { return null; }
}
const CLOSED_LIMIT = 500; // not-policy: more than this in one window is not counted, and the row says «not measured»

function allLandings(root: string, from: number, to: number): number | null {
  try {
    const { readMainLandings } = require('../../fed-state/main-landings.js') as typeof import('../../fed-state/main-landings.js');
    const result = readMainLandings(root, new Date(from), new Date(to));
    if (!result || result.commits.some(c => !c.pr)) return null;
    return new Set(result.commits.map(c => c.pr)).size;
  } catch { return null; }
}

const TAIL_BYTES = 16 * 1024 * 1024; // not-policy: both ledgers hold about 80 MB, and this is hours of them; the fleet tick must not read them whole
/** The end of a ledger that reaches back to `from`, every line whole · null = torn, or it does not reach that far. */
export function ledgerEnd(path: string, from: number, bytes = TAIL_BYTES): Record<string, unknown>[] | null {
  try {
    const size = statSync(path).size, start = Math.max(0, size - bytes), buf = Buffer.alloc(size - start), fd = openSync(path, 'r');
    try { readSync(fd, buf, 0, buf.length, start); } finally { closeSync(fd); }
    const lines = buf.toString('utf8').split('\n');
    if (lines.pop() !== '') return null;
    if (start > 0) lines.shift();
    const rows = lines.filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
    return start > 0 && !(Date.parse(String(rows[0]?.at)) < from) ? null : rows;
  } catch { return null; }
}

export function measureInstallEvidence(root: string, sha: string, from: number, to: number, closed = closedInWindow, all = allLandings): Evidence {
  const train = join(root, 'land-graph', 'train.jsonl'), land = join(root, 'land-graph', 'ledger.jsonl');
  let landed: number | null = null, refusal: string | null = null, ready: boolean | null = null;
  try {
    const rows = ledgerEnd(train, from);
    if (!rows) throw new Error('train ledger incomplete');
    const inWindow = rows.filter(r => { const at = Date.parse(String(r.at)); return at >= from && at <= to; });
    const revision = (r: Record<string, unknown>) => typeof r.rev === 'string' && sha.startsWith(r.rev) && r.rev.length >= 7;
    const landingRows = inWindow.filter(r => ['train.landed', 'individual.landed'].includes(String(r.event)) && !r.synthetic);
    if (rows.filter(r => ['train.landed', 'individual.landed'].includes(String(r.event)) && !r.synthetic).every(r => Number.isFinite(Date.parse(String(r.at))))
      && landingRows.every(r => typeof r.rev === 'string' && r.rev.length >= 7 && Number(r.pr) > 0 && /^[0-9a-f]{40}$/.test(String(r.mergeSha ?? '')))) {
      landed = new Set(landingRows.filter(revision).map(r => Number(r.pr))).size;
    }
    const refused = inWindow.filter(r => /(?:refused|held)$/.test(String(r.event))).at(-1);
    refusal = String(refused?.detail ?? refused?.why ?? '') || null;
    const gap = loadSmartMergeGraphPolicy().headMoveListMaxMin * 60_000, landRows = ledgerEnd(land, from - gap) as LedgerRow[] | null;
    if (landRows) {
      ready = readyForWindow(landRows, from, to, gap);
      const latest = landRows.filter(r => !r.synthetic && r.event === 'refused' && Date.parse(r.at) >= from && Date.parse(r.at) <= to).at(-1);
      if (latest?.why && (!refused || Date.parse(latest.at) >= Date.parse(String(refused.at)))) refusal = latest.why;
    }
  } catch { /* Leave unreadable evidence unknown. */ }
  return { after: clashCount(root, to, from + 1), landed, allLanded: all(root, from, to), closed: closed(from, to), ready, refusal };
}

export function lastInstallChecks(rows: readonly StageRow[]): InstallChecks[] {
  return rows.filter(r => r.phase === 'event' && r.meta?.installChecks).map(r => r.meta!.installChecks as InstallChecks);
}

/** The fleet tick answers each due row once. */
export function settleInstallChecks(io: RailIo, now: Date, read = measureInstallEvidence): InstallChecks[] {
  const release = tryAdvisoryFileLock(join(io.stateRoot, 'stage-ledger', 'rail-install-checks.lock'));
  if (!release) return [];
  try {
    const rows = readRailRows(io.stateRoot), done = new Set(lastInstallChecks(rows).map(r => r.install));
    const starts = rows.filter(r => r.phase === 'event' && r.meta?.installChecksStart).map(r => r.meta!.installChecksStart as Baseline);
    const rails = projectRail(rows).entries.filter(r => r.kind === 'rail' && r.outcome !== 'refused' && r.outcome !== 'up-to-date');
    const written: InstallChecks[] = [];
    for (const start of starts) {
      if (done.has(start.install)) continue;
      const index = rails.findIndex(r => r.id === start.install), rail = rails[index];
      if (!rail) continue;
      const failed = !!rail.endedAt && rail.outcome !== 'ok' && rail.hq?.outcome !== 'ok';
      const next = rails.slice(index + 1).find(r => {
        const sha = /([0-9a-f]{7,40})$/u.exec(r.hq?.target ?? r.target ?? '')?.[1];
        return (r.outcome === 'ok' || r.hq?.outcome === 'ok') && sha && !start.sha.startsWith(sha) && !sha.startsWith(start.sha);
      });
      const replaced = !failed && !!next;
      if (!replaced && (!rail.endedAt || +now < Date.parse(rail.endedAt) + opsNumber('rail-install.yaml#check_minutes', io.stateRoot) * 60_000)) continue;
      const from = Date.parse(rail.endedAt ?? rail.requestedAt);
      const result = judgeInstallChecks(start, replaced || failed ? { after: null, landed: null, allLanded: null, closed: null, ready: null, refusal: null } : read(io.stateRoot, start.sha, from, +now), opsNumber('rail-install.yaml#clash_drop_percent', io.stateRoot), replaced);
      if (failed) { result.landingReason = 'install failed'; result.clashReason = 'install failed'; }
      if (result.landing === 'bad' || result.clash === 'bad') io.incident?.({ key: `rail-install-check:${start.install}`, owner: io.policy.owner, severity: 'P1', detail: [result.landingReason, result.clashReason].filter(Boolean).join(' · '), refs: [`stage-ledger:rail:${start.install}`] });
      if (appendStage(io.stateRoot, { stage: RAIL_STAGE, id: `install-check-${start.install}`, phase: 'event', at: now.toISOString(), actor: 'STAGE-LEDGER', reason: 'after install checks', path: 'rail', subject: start.install, meta: { installChecks: result } })) written.push(result);
    }
    return written;
  } finally { release(); }
}

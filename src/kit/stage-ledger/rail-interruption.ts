import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { readJsonlTail } from '../qa-ledger/ledger-live.js';
import { opsNumber } from '../ops-values/reader.js';
import { loadServeUpgradePolicy } from '../serve-upgrade-watch/index.js';

type Event = Record<string, unknown>;
function interrupted(root: string, since: number) {
  const path = join(root, 'pty/manifest.db');
  if (!existsSync(path)) return null;
  let db;
  try {
    db = new Database(path, { readonly: true });
    return db.query<{ n: number }, [number, number]>(`SELECT COUNT(*) n FROM pty_manifest
      WHERE kind='tui' AND turn_state='busy' AND (abort_requested_at>=? OR closed_at>=?)`).get(since, since)?.n ?? null;
  } catch { return null; } finally { db?.close(); }
}

// The rail owns the deadline, never a kill signal. Missing measurements remain unknown.
export async function interruptionCanary(root: string, sha: string, since: number, waitForTrain: boolean) {
  const policy = loadServeUpgradePolicy();
  const deadline = since + opsNumber('serve-upgrade-watch.yaml#drain_warn_sec', root) * 1000;
  const limit = opsNumber('serve-upgrade-watch.yaml#receipt_rows', root);
  const train = join(root, 'land-graph/train.jsonl');
  const target = (e: Event) => String(e.to).endsWith('@' + sha.slice(0, 12));
  for (;;) {
    const rows = readJsonlTail<Event>(train, limit).filter(e => Date.parse(String(e.at)) >= since);
    const handoff = rows.find(e => e.event === 'train.upgrade-handoff' && target(e));
    const checks = rows.find(e => e.event === 'train.upgrade-checks' && target(e))?.checks;
    const finished = new Set(rows.filter(e => e.event === 'train.check-ended').map(e => e.check));
    const missing = Array.isArray(checks) ? checks.filter(id => !finished.has(id)).length : null;
    const left = deadline - Date.now();
    const retired = rows.some(e => e.event === 'train.upgrade-restart' && target(e));
    if (waitForTrain && left > 0 && (!handoff || (!retired && missing !== 0))) {
      await Bun.sleep(Math.min(left, policy.checkEverySec * 1000));
      continue;
    }
    const ticks = readJsonlTail<Event>(join(root, 'loop-agents/fleet-conductor/events.jsonl'), limit)
      .filter(e => e.kind === 'place-tick').map(e => Date.parse(String(e.ts)));
    const kpi = {
      inFlightChecksLost: retired || missing === 0 ? missing : null, checksPending: retired ? 0 : missing,
      trainIdleMin: typeof handoff?.gapSec === 'number' ? handoff.gapSec / 60 : null,
      // The fleet places every 5 to 15 minutes and an install takes 6, so most installs saw no tick at all and said «모름». What counts is
      // the wait beyond the longest usual one, up to now.
      fleetPlacementStoppedMin: placementPause(ticks, since, Date.now()),
      handTurnsInterrupted: interrupted(root, since),
    };
    const breached = (waitForTrain && !handoff) || Object.entries(kpi).some(([key, n]) => key !== 'trainIdleMin' && key !== 'fleetPlacementStoppedMin' && n !== null && n > 0)
      || (kpi.fleetPlacementStoppedMin ?? 0) >= 10
      || (kpi.trainIdleMin !== null && kpi.trainIdleMin * 60 > policy.checkEverySec);
    return { switched: !waitForTrain || !!handoff, kpi: { ...kpi, breached } };
  }
}

export const LATE_LAND_WORKER = 'land-worker-late:';
/** Did a worker of one of these builds (this install or a later one) take over the landing after `since`? */
function landWorkerCame(rows: readonly Event[], shas: readonly string[], since: number): boolean {
  const of = (text: unknown) => shas.some(sha => String(text ?? '').includes(sha.slice(0, 12)));
  return rows.some(e => Date.parse(String(e.at)) >= since && (e.event === 'train.upgrade-handoff' ? of(e.to) : e.event !== 'train.upgrade-worker-ready' && of(e.rev)));
}
/** One line: how long the new land worker is waited for, and what the old one did last. */
export function landWorkerLate(root: string, sha: string, since: number, now: Date): string {
  const rows = readJsonlTail<Event>(join(root, 'land-graph/train.jsonl'), opsNumber('serve-upgrade-watch.yaml#receipt_rows', root));
  const at = (e: Event | undefined) => e ? String(e.at).slice(11, 19) + 'Z' : 'none';
  const ready = rows.find(e => Date.parse(String(e.at)) >= since && e.event === 'train.upgrade-worker-ready' && String(e.identity).endsWith('@' + sha.slice(0, 12)));
  const last = rows.filter(e => !String(e.rev ?? '').startsWith(sha.slice(0, 12)) && !/^train\.(upgrade-|shard)/u.test(String(e.event))).at(-1);
  return `새 착지 일꾼이 아직 일을 넘겨받지 않았습니다 · ${sha.slice(0, 12)} · 기다린 시간 ${Math.round((+now - since) / 60_000)}분 · 새 일꾼 준비 ${at(ready)} · 옛 일꾼의 마지막 일 ${last ? `${String(last.event)} ${at(last)}${last.rev ? '' : ' (어느 판의 일인지 모름)'}` : '없음'}`;
}

// RAIL-INTERRUPTION-LEDGER — one row per install: what it stopped. The door's own measurement ends with the install, but the train changes
// over 12 minutes later and the fleet places again after 10, so the row is written once those have had their time.

/** Every number is null when it could not be measured: never read null as zero. Scope: HQ's fleet conductor, land train, scheduled runs and TUI seats. */
export interface InstallInterruption {
  readonly install: string; readonly sha: string | null; readonly from: string; readonly to: string;
  /** minutes without a placement tick beyond the longest pause of the ten ticks before the install (the cause may also be load) */
  readonly placementStoppedMin: number | null;
  readonly trainStoppedSec: number | null;
  readonly runsCut: number | null; readonly handTurnsCut: number | null; readonly checksCut: number | null;
  /** did the check after an install (land rail-watch) measure this build? On 12-22 it had measured none for 13 hours and said nothing. */
  readonly checked: boolean | null;
}

function count(path: string, sql: string, args: (string | number)[]): number | null {
  if (!existsSync(path)) return null;
  let db: Database | undefined;
  try { db = new Database(path, { readonly: true }); return (db.query(sql).get(...args) as { n: number }).n; } catch { return null; } finally { db?.close(); }
}

export function installChecked(stateRoot: string, sha: string | null, from: number): boolean | null {
  if (!sha) return null;
  const { readRailWatch } = require('../../land-graph/rail-watch.js') as typeof import('../../land-graph/rail-watch.js');
  const watch = readRailWatch(stateRoot);
  if ([...watch.seen ?? [], watch.sha ?? ''].some(s => s.startsWith(sha))) return true;
  return watch.seen || !watch.at || Date.parse(watch.at) < from ? false : null;
}

export function placementPause(ticks: readonly number[], from: number, to: number): number | null {
  const at = ticks.reduce((last, t, i) => t <= from ? i : last, -1), before = ticks.slice(Math.max(0, at - 10), at + 1);
  if (before.length < 3) return null;
  const usual = Math.max(...before.slice(1).map((t, i) => t - before[i]!));
  const during = [ticks[at]!, ...ticks.filter(t => t > from && t < to), ticks.find(t => t >= to) ?? to];
  return Math.round(during.slice(1).reduce((sum, t, i) => sum + Math.max(0, t - during[i]! - usual), 0) / 6000) / 10;
}

/** Called by every fleet tick. Writes the rows that are due into the rail ledger, and tells the release owner once about an install that cut something. */
export async function settleInterruptions(io: import('./rail.js').RailIo, now: Date): Promise<InstallInterruption[]> {
  const { projectRail, readRailRows, RAIL_STAGE, shortTarget } = await import('./rail.js');
  const { appendStage } = await import('./index.js');
  const rule = (io.policy.doc.interruption ?? {}) as { settle_min?: number; lookback_h?: number; tell_min?: number };
  const settle = Math.max(1, Number(rule.settle_min) || 30) * 60_000, oldest = +now - Math.max(1, Number(rule.lookback_h) || 24) * 3_600_000;
  const rows = readRailRows(io.stateRoot), known = new Set(rows.filter(r => r.phase === 'event' && r.meta?.interruption).map(r => (r.meta!.interruption as InstallInterruption).install));
  const rails = projectRail(rows).entries.filter(e => e.kind === 'rail' && e.outcome !== 'refused' && e.outcome !== 'up-to-date' && Date.parse(e.requestedAt) >= oldest);
  const written: InstallInterruption[] = [];
  let ticks: number[] | undefined, trainAll: Event[] | undefined;
  for (const [i, e] of rails.entries()) {
    const from = Date.parse(e.requestedAt), next = rails[i + 1], settled = Date.parse(e.endedAt ?? e.requestedAt) + settle, to = Math.min(settled, next ? Date.parse(next.requestedAt) : Infinity);
    // A rail that is still running (59 min at most) is measured once it ended; one that died without an end row, later.
    if (known.has(e.id) || to > +now || (!e.endedAt && !next && +now - from < 4 * settle)) continue;
    ticks ??= readJsonlTail<Event>(join(io.stateRoot, 'loop-agents/fleet-conductor/events.jsonl'), opsNumber('serve-upgrade-watch.yaml#receipt_rows', io.stateRoot))
      .filter(t => t.kind === 'place-tick').map(t => Date.parse(String(t.ts)));
    trainAll ??= readJsonlTail<Event>(join(io.stateRoot, 'land-graph/train.jsonl'), opsNumber('serve-upgrade-watch.yaml#receipt_rows', io.stateRoot));
    const train = trainAll.filter(t => /^train\.(upgrade-|check-ended)/.test(String(t.event))).filter(t => Date.parse(String(t.at)) >= from), target = e.target ?? e.hq?.target;
    const switched = train.filter(t => t.event === 'train.upgrade-handoff' && Date.parse(String(t.at)) < to && typeof t.gapSec === 'number');
    const owed = train.filter(t => t.event === 'train.upgrade-checks' && Date.parse(String(t.at)) < to).flatMap(t => Array.isArray(t.checks) ? t.checks : []);
    const ended = new Set(train.filter(t => t.event === 'train.check-ended').map(t => t.check));
    const restarted = train.some(t => t.event === 'train.upgrade-restart');
    const iso = (t: number) => new Date(t).toISOString();
    const row: InstallInterruption = { install: e.id, sha: target ? shortTarget(target) : null, from: iso(from), to: iso(to),
      placementStoppedMin: placementPause(ticks, from, to),
      trainStoppedSec: switched.length ? Math.round(switched.reduce((n, t) => n + Number(t.gapSec), 0) * 10) / 10 : null,
      runsCut: count(join(io.stateRoot, 'graph-trigger-registry.db'), "SELECT COUNT(*) n FROM graph_trigger_launches WHERE status='lost' AND ended_at>=? AND ended_at<?", [iso(from), iso(to)]),
      handTurnsCut: count(join(io.stateRoot, 'pty/manifest.db'), `SELECT COUNT(*) n FROM pty_manifest WHERE kind='tui' AND turn_state='busy'
        AND (abort_requested_at>=? AND abort_requested_at<? OR closed_at>=? AND closed_at<?)`, [from, to, from, to]),
      checksCut: switched.length && restarted ? owed.filter(id => !ended.has(id)).length : null,
      checked: e.hq?.outcome === 'ok' && e.hq.target ? installChecked(io.stateRoot, shortTarget(e.hq.target), from) : null };
    const before = written.at(-1) ?? lastInterruptions(rows, 1)[0];
    if (!appendStage(io.stateRoot, { stage: RAIL_STAGE, id: `interruption-${e.id}`, phase: 'event', at: now.toISOString(), actor: 'STAGE-LEDGER', reason: 'what the install stopped', path: e.kind, subject: io.host, meta: { interruption: row } })) continue;
    written.push(row);
    // The first tick after this ships fills in the last day: only an install that just settled is news.
    if (+now - to < 2 * settle && ((row.runsCut ?? 0) + (row.handTurnsCut ?? 0) + (row.checksCut ?? 0) > 0 || (row.placementStoppedMin ?? 0) >= Math.max(1, Number(rule.tell_min) || 10))) io.incident?.({ key: `rail-interruption:${e.id}`, owner: 'RELEASE', severity: 'P1', detail: interruptionLine(row), refs: [`stage-ledger:rail:${e.id}`] });
    // LATE-LAND-WORKER: the install itself passed, so a land worker that never took over must be said here, loudly and once. The next install does not
    // excuse it once the change had its usual budget; a worker of a later build counts as the change.
    const later = rails.slice(i).map(r => r.target ?? r.hq?.target).filter((t): t is string => !!t);
    if (+now - to < 2 * settle && to - from >= opsNumber('serve-upgrade-watch.yaml#drain_warn_sec', io.stateRoot) * 1000 && trainAll.length && row.sha
      && (e.outcome === 'ok' || e.hq?.outcome === 'ok') && !landWorkerCame(trainAll, later, from))
      for (const owner of ['TRAIN-MANAGER', 'DIRECTOR']) io.incident?.({ key: `${LATE_LAND_WORKER}${row.sha}:${owner}`, owner, severity: 'P1', detail: landWorkerLate(io.stateRoot, row.sha, from, now), refs: [`stage-ledger:rail:${e.id}`] });
    // The next install may come before the check had its turn: once is no fault, twice in a row is.
    if (+now - to < 2 * settle && row.checked === false && (to === settled || before?.checked === false)) for (const owner of ['RELEASE', 'DIRECTOR'])
      io.incident?.({ key: `rail-unchecked:${e.id}:${owner}`, owner, severity: 'P1', detail: `설치 뒤 점검이 이 설치를 한 번도 재지 않았습니다 · ${interruptionLine(row)}`, refs: [`stage-ledger:rail:${e.id}`] });
  }
  return written;
}

export function lastInterruptions(rows: readonly import('./index.js').StageRow[], limit = 5): InstallInterruption[] {
  return rows.filter(r => r.phase === 'event' && r.meta?.interruption).map(r => r.meta!.interruption as InstallInterruption).sort((a, b) => a.from.localeCompare(b.from)).slice(-limit);
}
export function interruptionLine(r: InstallInterruption): string {
  const n = (v: number | null, unit: string) => v === null ? '모름' : `${v}${unit}`;
  return `설치 ${r.from.slice(5, 16).replace('T', ' ')}Z ${r.sha ?? '판 모름'} · 배치 멈춤 ${n(r.placementStoppedMin, '분')} · 열차 멈춤 ${n(r.trainStoppedSec, '초')} · 끊긴 예약 실행 ${n(r.runsCut, '건')} · 끊긴 손 턴 ${n(r.handTurnsCut, '건')} · 끊긴 착지 검사 ${n(r.checksCut, '건')} · 설치 뒤 점검 ${r.checked === undefined || r.checked === null ? '모름' : r.checked ? '돌았음' : '안 돌았음'}`;
}

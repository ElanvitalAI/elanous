// FLEET-CANDIDATES-TRUTH (0.4.24 · DIRECTOR 12-22): the post-land security pass read only `landed` ledger rows that carry the
// receipt line. A hand land writes no such row, so from 12-19 the pass had nothing to read and its status said 0. In 24 h, 842 PRs
// reached main · 32 touched a security-4 path · none of the 32 had a row. This module reads what main really holds — a hand land and
// a train land are the same squash commit. Git only (no GitHub API).
//
// 세 얼굴: 관측 = <stateRoot>/land-graph/post-land-main.json (every live tick) → `eln land graph status` line · 판단 근거 = the
// commit's own files against security4-paths.yaml · 수복과 인계 = an unread main or PR head stays «미측정» with its reason and is
// read again next tick; it is never written as 0. A land that waits longer than the look-back stays owed: the next read starts at the
// oldest land still owed, and the status line names how many wait past it and the oldest age.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { security4Hits } from '../judge-butler/done-when.js';
import type { LedgerRow } from './land-graph.js';
import type { GitRun } from './landed-local.js';

export interface MainFileStat {
  readonly path: string;
  readonly oldPath?: string;
  readonly added: number | null;
  readonly deleted: number | null;
  readonly renamed: boolean;
}
export interface MainLand { readonly pr: number | null; readonly sha: string; readonly at: string; readonly author: string; readonly files: readonly string[]; readonly fileStats?: readonly MainFileStat[] }
export type MainLandsRead = { readonly ok: true; readonly lands: readonly MainLand[] } | { readonly ok: false; readonly why: string };
export type PrHeadsRead = { readonly ok: true; readonly heads: ReadonlyMap<number, string> } | { readonly ok: false; readonly why: string };
/** The two git reads the pass needs: the squash commits on main since a time · the head each PR was merged at. */
export interface MainLandReads { lands(sinceMs: number): MainLandsRead; heads(prs: readonly number[]): PrHeadsRead }

const failure = (what: string, r: ReturnType<GitRun>): { ok: false; why: string } => ({ ok: false, why: `${what} unreadable: ${r.error ? String(r.error.message).slice(0, 120) : `exit ${r.status}`}` });

const NUMSTAT_LINE = /^(\d+|-)\t(\d+|-)\t(.*)$/u;

function parseNumstatBody(body: string): { files: string[]; fileStats?: MainFileStat[] } {
  const tokens = body.split('\0').map(t => t.replace(/^\n/, ''));
  const files: string[] = [];
  const fileStats: MainFileStat[] = [];
  let unreadable = false;
  for (let i = 0; i < tokens.length;) {
    const tok = tokens[i]!;
    if (!tok) { i++; continue; }
    const m = NUMSTAT_LINE.exec(tok);
    if (!m) {
      files.push(tok);
      unreadable = true;
      i++;
      continue;
    }
    const added = m[1] === '-' ? null : Number(m[1]);
    const deleted = m[2] === '-' ? null : Number(m[2]);
    const rest = m[3]!;
    if (rest === '') {
      const oldPath = tokens[i + 1] ?? '';
      const newPath = tokens[i + 2] ?? '';
      if (oldPath) files.push(oldPath);
      if (newPath) files.push(newPath);
      if (newPath || oldPath) fileStats.push({ path: newPath || oldPath, ...(oldPath ? { oldPath } : {}), added, deleted, renamed: true });
      i += 3;
    } else {
      files.push(rest);
      fileStats.push({ path: rest, added, deleted, renamed: false });
      i += 1;
    }
  }
  return unreadable ? { files } : { files, fileStats };
}

export function gitMainLandReads(git: GitRun, ref = 'origin/main', remote = 'origin'): MainLandReads {
  return {
    lands(sinceMs) {
      // -M --numstat: renames keep both old & new path in `files` while reporting 0/0 + renamed for pure renames.
      const r = git(['log', ref, '--first-parent', '-M', '--numstat', '-z', `--since=${new Date(sinceMs).toISOString()}`, '--format=%x01%H%x02%cI%x02%an%x02%s%x02']);
      if (r.status !== 0) return failure(`git log ${ref}`, r);
      return { ok: true, lands: (r.stdout ?? '').split('\x01').slice(1).map(block => {
        const [sha, at, author, subject, body] = block.split('\x02') as [string, string, string, string, string];
        const pr = /\(#([1-9]\d*)\)\s*$/.exec(subject)?.[1];
        const parsed = parseNumstatBody(body ?? '');
        return { pr: pr ? Number(pr) : null, sha, at, author, ...parsed };
      }) };
    },
    heads(prs) {
      if (!prs.length) return { ok: true, heads: new Map() };
      const r = git(['ls-remote', remote, ...prs.map(n => `refs/pull/${n}/head`)]);
      if (r.status !== 0) return failure('PR heads', r);
      return { ok: true, heads: new Map([...(r.stdout ?? '').matchAll(/^([0-9a-f]{40,64})\trefs\/pull\/(\d+)\/head$/gm)].map(m => [Number(m[2]), m[1]!])) };
    },
  };
}

export interface MainSecurityState {
  readonly at: string;
  /** null = main was read · a text = why it was not (no count below may then be shown). */
  readonly unmeasured: string | null;
  readonly lookbackH: number;
  readonly landed: number;
  readonly security: number;
  /** security-4 lands with no score yet · of these, how many have no `landed` ledger row (= landed outside the train). */
  readonly waiting: number;
  readonly noLedgerRow: number;
  /** lands hit only by a scene fixture's path (security-review.yaml scene_paths) — counted, never owed. */
  readonly sceneOnly: number;
  /** null = this window's room is known · a text = the operating value could not be read, so nothing was opened. */
  readonly held: string | null;
  /** When the oldest land still owed reached main (null = none owed) · the next read starts no later than this. A failed read keeps it. */
  readonly oldestWaitingAt: string | null;
  /** Owed lands older than the look-back · scored first in the next window. */
  readonly carried: number;
  /** security-4 commits on main whose subject names no PR — nobody can review them by number. */
  readonly noPr: readonly string[];
  readonly lastScoredAt: string | null;
  readonly unmeasuredLines?: number;
}
export interface MainSecurityWaiting { readonly pr: number; readonly author: string; readonly hits: string[]; readonly at: string; readonly carried: boolean; readonly fileStats?: readonly MainFileStat[] }

/** The security-4 lands on main that no row has scored · one answer for a hand land and a train land. */
export function measureMainSecurity(reads: MainLandReads, rows: readonly LedgerRow[], now: Date, policy: { mainLookbackH: number; mainLostRecordH: number; scenePaths: readonly string[] },
  prev: Pick<MainSecurityState, 'oldestWaitingAt' | 'noPr'> | 'none' | 'broken' = 'none'): { state: MainSecurityState; waiting: MainSecurityWaiting[]; statsByPr: ReadonlyMap<number, readonly MainFileStat[]> } {
  const lookbackH = policy.mainLookbackH;
  const lookbackFrom = now.getTime() - lookbackH * 3_600_000;
  const owedFrom = prev === 'broken' ? now.getTime() - policy.mainLostRecordH * 3_600_000 : prev === 'none' || !prev.oldestWaitingAt ? lookbackFrom : Date.parse(prev.oldestWaitingAt) - 1_000;
  const old = typeof prev === 'string' ? { oldestWaitingAt: null, noPr: [] } : prev;
  let read: MainLandsRead;
  try { read = reads.lands(Math.min(lookbackFrom, owedFrom)); } catch (e) { read = { ok: false, why: String(e).slice(0, 160) }; }
  const scored = new Set<number>(); const landedRows = new Set<number>(); let lastScoredAt: string | null = null;
  for (const r of rows) {
    if (r.event === 'landed') landedRows.add(r.pr);
    if (r.event === 'post-land-reviewed' ? !(r.why ?? '').startsWith('overdue') : r.event === 'post-land-review' && (r.why ?? '').startsWith('queued ') && !(r.why ?? '').startsWith('queued none ')) {
      scored.add(r.pr);
      if (!lastScoredAt || r.at > lastScoredAt) lastScoredAt = r.at;
    }
  }
  const base = { at: now.toISOString(), lookbackH, lastScoredAt, held: null };
  if (!read.ok) return { state: { ...base, unmeasured: read.why, landed: 0, security: 0, waiting: 0, noLedgerRow: 0, sceneOnly: 0, noPr: old.noPr, oldestWaitingAt: old.oldestWaitingAt, carried: 0 }, waiting: [], statsByPr: new Map() };
  const waiting = new Map<number, MainSecurityWaiting>(); const statsByPr = new Map<number, readonly MainFileStat[]>(); const noPr = new Set<string>(old.noPr); let security = 0; let sceneOnly = 0;
  for (const land of read.lands) {
    if (land.pr !== null && land.fileStats?.length) statsByPr.set(land.pr, [...(statsByPr.get(land.pr) ?? []), ...land.fileStats]);
    const hits = security4Hits(land.files);
    if (!hits.length) continue;
    security++;
    if (hits.every(hit => policy.scenePaths.some(p => hit.slice(hit.indexOf(':') + 1).startsWith(p)))) { sceneOnly++; continue; }
    if (land.pr === null) noPr.add(land.sha.slice(0, 12));
    else if (!scored.has(land.pr)) {
      const prevW = waiting.get(land.pr);
      const mergedStats = prevW?.fileStats || land.fileStats ? [...(prevW?.fileStats ?? []), ...(land.fileStats ?? [])] : undefined;
      waiting.set(land.pr, { pr: land.pr, author: land.author, at: land.at, carried: Date.parse(land.at) < lookbackFrom, hits: [...new Set([...hits, ...(prevW?.hits ?? [])])], ...(mergedStats ? { fileStats: mergedStats } : {}) });
    }
  }
  const owed = [...waiting.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const unmeasuredLines = owed.filter(w => !w.fileStats?.some(f => f.added !== null && f.deleted !== null)).length;
  return { waiting: owed, statsByPr, state: { ...base, unmeasured: null, landed: read.lands.length, security, waiting: waiting.size,
    noLedgerRow: [...waiting.keys()].filter(pr => !landedRows.has(pr)).length, sceneOnly, noPr: [...noPr],
    oldestWaitingAt: owed[0]?.at ?? null, carried: owed.filter(w => w.carried).length, ...(unmeasuredLines > 0 ? { unmeasuredLines } : {}) } };
}

/** How many more reviews this window may open · the window is the last `windowMin` minutes (windows are hours apart). */
export function windowRoom(rows: readonly LedgerRow[], now: Date, windowMin: number, max: number): number {
  const opened = rows.filter(r => r.event === 'post-land-review' && (r.why ?? '').startsWith('queued ') && now.getTime() - Date.parse(r.at) < windowMin * 60_000).length;
  return Math.max(0, max - opened);
}

const statePath = (stateRoot: string): string => join(stateRoot, 'land-graph', 'post-land-main.json');

export function writeMainSecurityState(stateRoot: string, state: MainSecurityState): void {
  const path = statePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(state));
  renameSync(`${path}.${process.pid}.tmp`, path);
}

/** What the last tick wrote · 'none' = never written · 'broken' = there, but not readable. */
export function readMainSecurityState(stateRoot: string): MainSecurityState | 'none' | 'broken' {
  let text: string;
  try { text = readFileSync(statePath(stateRoot), 'utf8'); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'broken'; }
  try {
    const s = JSON.parse(text) as MainSecurityState;
    return s && Array.isArray(s.noPr) && (s.oldestWaitingAt === null || Number.isFinite(Date.parse(s.oldestWaitingAt))) ? s : 'broken';
  } catch { return 'broken'; }
}

/** The status line's part about main · no record, a broken record or a failed read = «미측정», never a 0. */
export function mainSecurityStatus(stateRoot: string): string {
  const s = readMainSecurityState(stateRoot);
  if (typeof s === 'string') return `main 보안 착지 미측정 (${s === 'none' ? '읽은 기록 없음' : '기록 손상'})`;
  const last = `마지막 점수 ${s.lastScoredAt ?? '없음'}`;
  const age = s.oldestWaitingAt ? ` · 가장 오래된 대기 ${Math.floor((Date.parse(s.at) - Date.parse(s.oldestWaitingAt)) / 3_600_000)}시간` : '';
  if (s.unmeasured !== null || !Number.isInteger(s.waiting)) return `main 보안 착지 미측정 (${s.unmeasured ?? '기록 손상'} · ${s.at})${age} · ${last}`;
  return `main 착지 ${s.landed} 중 보안 경로 ${s.security} · 점수 대기 ${s.waiting} (원장 착지 행 없음 ${s.noLedgerRow} · ${s.lookbackH}h 넘긴 이월 ${s.carried})${age}${s.unmeasuredLines ? ` · 줄 수 미측정 ${s.unmeasuredLines}` : ''} · 시험 장면만 ${s.sceneOnly}`
    + `${s.held ? ` · 이번 창 보류: ${s.held}` : ''}`
    + `${s.noPr.length ? ` · PR 번호 없는 커밋 ${s.noPr.length}: ${s.noPr.slice(-3).join(' ')}` : ''} · ${last} · 읽은 시각 ${s.at}`;
}

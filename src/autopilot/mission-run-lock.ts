// ── Mission Run Lock (대표 2026-07-12) ────────────────────────────────────
//
// 대표 지적: "재실행 후 재실행중이라는 문맥도 모르고 있을수도 있다." → 같은 미션에
// run-mission 프로세스가 둘 이상 뜨면 각자 페이즈를 경쟁 집행(double-fire)한다.
//
// 파일 락 + pid liveness 로 single-flight 를 보장한다. run-mission 이 시작 시 acquire,
// 종료 시 release. rerunMission 은 spawn 전 isRunLockActive 로 "이미 실행 중" 을 인지해
// 리셋·재spawn 을 거부(진행 중인 세대를 오염시키지 않음). stale 락(죽은 pid)은 자동 청소.

import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { elanousStateRoot } from './state-paths.js';
import { endedRows } from '../kit/fleet-conductor/ended-batches.js';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { loadMissionHarvestPolicy, parseMissionInbox } from '../kit/fleet-conductor/mission-harvest.js';
import { createHash } from 'node:crypto';
import { debug } from '../debug/log.js';

export interface RunLockHolder {
  pid: number;
  reason?: string;
  at?: string;
}

export interface OverlapRecord {
  missionId: string;
  goal?: string;
  pid: number;
  reason: string;
  activePids: number[];
  at: string;
}

export interface RunLockOpts {
  /** 락 디렉토리(테스트 격리). 기본 ~/.elanous/autopilot/run-locks. */
  baseDir?: string;
  /** 이 프로세스 pid(테스트 주입). 기본 process.pid. */
  pid?: number;
  /** pid 생존 판정(테스트 주입). 기본 process.kill(pid,0). */
  isAlive?: (pid: number) => boolean;
  /** 같은 골의 중복 실행을 막기 위한 골 문자열(선택). */
  goal?: string;
  /** 의도적 중복 실행 시 명시적 사유(비어있지 않은 문자열). 없으면 중복 거부. */
  overlapReason?: string;
  /** 의도적 중복 허용 시 호출되는 관측 콜백. */
  onOverlap?: (record: OverlapRecord) => void;
  /** 현재 시각(테스트 주입). */
  now?: () => Date;
}

function lockDir(opts?: RunLockOpts): string {
  return opts?.baseDir ?? join(elanousStateRoot(), 'autopilot', 'run-locks');
}

/** Goal and branch form one shared claim identity across worker servers. */
export function runLockKey(goalId: string, branch: string): string {
  return `${goalId}\u0000${branch}`;
}

/** A registration this old is over even when no batch says so (125 of 411 lines stood like that on 12-29 and would hold their branch for good). */
const REGISTRATION_OVER_MS = 48 * 3_600_000; // not-policy: longer than any mission runs, not a tuning value
const registrationOver = (at: unknown, ms = REGISTRATION_OVER_MS): boolean => typeof at === 'string' && Date.now() - Date.parse(at) > ms;
/** HQ follows a registered mission as a placed batch and ends that batch when its server is gone or silent. One that no batch follows after this long
 *  died before HQ saw it work: nothing will ever write its end. */
const REGISTRATION_UNSEEN_MS = 3 * 3_600_000; // not-policy: as long as a silent batch is waited for (placement.lost_after_min)

/** Another server's running registration of this branch. A finished mission does not hold it, and a broken line is passed over: one bad record must not stop every mission. */
export function hqBranchRefusalText(text: string, branch: string, host: string, overrideReason?: string, ended: (missionId: string) => boolean = () => false): string | null {
  if (!branch.trim() || !host.trim()) return 'Branch and host are required';
  if (overrideReason !== undefined && !overrideReason.trim()) return 'A duplicate override requires a nonblank reason';
  const inbox = parseMissionInbox(Buffer.from(text, 'utf8'), 0);
  if (inbox.refused.length) debug.log('agent-mission', 'hq-branch-records-partial', { unreadable: inbox.refused.length, readable: inbox.rows.length });
  if (overrideReason !== undefined) return null;
  const other = inbox.rows.find(row => row.branch === branch && row.host.toLowerCase() !== host.toLowerCase() && !registrationOver(row.at) && !ended(row.missionId));
  return other ? `Branch ${branch} is already registered on ${other.host}` : null;
}

/** True when HQ's own records say this registered mission is over: its batch left the ledger, stands there with an end, or never came. */
export function missionEndedAtHq(dir: string, missionId: string): boolean {
  if (endedRows(dir, { words: [JSON.stringify(missionId)] }).some(b => b.missionId === missionId)) return true;
  const read = readHqBranchRecords(dir); // drops the registrations that are over
  return read.ok && !read.records.some(record => record.missionId === missionId);
}

/** HQ's registrations, checked before a spot mission's worktree is made. Records that cannot be read are said in the log and hold nobody. */
export function hqBranchRefusal(dir: string, branch: string, host: string, overrideReason?: string): string | null {
  let text = '';
  try { text = readFileSync(join(dir, loadMissionHarvestPolicy().inbox), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') debug.log('agent-mission', 'hq-branch-records-unread', { error: String(error).slice(0, 160) }, { level: 'warn' });
  }
  return hqBranchRefusalText(text, branch, host, overrideReason, id => missionEndedAtHq(dir, id));
}

/** 미션 id → 락 파일 경로(id 해시로 파일명 안전화). 순수(경로 계산만). */
export function runLockPath(missionId: string, opts?: RunLockOpts): string {
  const hash = createHash('sha1').update(missionId).digest('hex').slice(0, 16);
  return join(lockDir(opts), `${hash}.lock`);
}

/** 골 문자열 → 골 단위 락 파일 경로. 공백 정규화 후 해시. */
export function goalRunLockPath(goal: string, opts?: RunLockOpts): string {
  return runLockPath(`goal:${goal.trim()}`, opts);
}

/** 의도적 중복 실행 사유 기록 파일 경로. */
export function overlapRecordsPath(opts?: RunLockOpts): string {
  return join(lockDir(opts), 'overlaps.jsonl');
}

function defaultIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (e) { return (e as { code?: string })?.code !== 'ESRCH'; } // Unknown errors cannot prove a process is dead.
}

function parseHolders(raw: string): RunLockHolder[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as { holders?: unknown };
    if (!Array.isArray(parsed.holders) || parsed.holders.length === 0 || parsed.holders.some(
      (h: RunLockHolder) => !h || !Number.isSafeInteger(h.pid) || h.pid <= 0,
    )) throw new Error('Unknown lock holder');
    return parsed.holders as RunLockHolder[];
  }
  if (!/^[1-9]\d*$/.test(trimmed)) throw new Error('Unknown lock holder');
  const pid = Number(trimmed);
  if (!Number.isSafeInteger(pid)) throw new Error('Unknown lock holder');
  return [{ pid }];
}

function readLiveHolders(p: string, isAlive: (pid: number) => boolean): RunLockHolder[] {
  try {
    const holders = parseHolders(readFileSync(p, 'utf8'));
    const live = holders.filter((h) => isAlive(h.pid));
    if (live.length === 0) {
      try { rmSync(p, { force: true }); } catch { /* fail-soft */ } // stale 청소
      return [];
    }
    if (live.length < holders.length) {
      try { writeFileSync(p, JSON.stringify({ holders: live })); } catch { /* fail-soft */ }
    }
    return live;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** 기록된 의도적 중복 실행 사유 목록을 읽는다(손상된 줄은 건너뜀). */
export function readOverlapRecords(opts?: RunLockOpts): OverlapRecord[] {
  const p = overlapRecordsPath(opts);
  if (!existsSync(p)) return [];
  try {
    const out: OverlapRecord[] = [];
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const rec = JSON.parse(trimmed) as Partial<OverlapRecord>;
        if (typeof rec.missionId === 'string' && typeof rec.reason === 'string' && rec.reason.trim().length > 0) {
          out.push(rec as OverlapRecord);
        }
      } catch { /* skip malformed line */ }
    }
    return out;
  } catch { return []; }
}

/** 미션(또는 동일 골)에 살아있는 run-mission 락이 있나. stale(죽은 pid) 락은 발견 즉시 청소하고 false. */
export function isRunLockActive(missionId: string, opts?: RunLockOpts): boolean {
  const isAlive = opts?.isAlive ?? defaultIsAlive;
  try {
    if (readLiveHolders(runLockPath(missionId, opts), isAlive).length > 0) return true;
    const normalizedGoal = opts?.goal?.trim();
    if (normalizedGoal && readLiveHolders(goalRunLockPath(normalizedGoal, opts), isAlive).length > 0) return true;
    return false;
  } catch { return true; }
}

/** 락 획득 — 이미 살아있는 락이 있으면 명시적이고 비어있지 않은 overlapReason 이 있을 때만 허용·기록, 없으면 false. */
export function acquireRunLock(missionId: string, opts?: RunLockOpts): boolean {
  const pid = opts?.pid ?? process.pid;
  const isAlive = opts?.isAlive ?? defaultIsAlive;
  const reason = typeof opts?.overlapReason === 'string' ? opts.overlapReason.trim() : '';
  const normalizedGoal = opts?.goal?.trim() || undefined;

  const missionPath = runLockPath(missionId, opts);
  const goalPath = normalizedGoal ? goalRunLockPath(normalizedGoal, opts) : undefined;
  let missionLive: RunLockHolder[];
  let goalLive: RunLockHolder[];
  try {
    missionLive = readLiveHolders(missionPath, isAlive);
    goalLive = goalPath ? readLiveHolders(goalPath, isAlive) : [];
  } catch { return false; }
  const activePids = Array.from(new Set([...missionLive, ...goalLive].map((h) => h.pid)));
  const isOverlap = activePids.length > 0;

  if (isOverlap && !reason) return false;

  const at = (opts?.now?.() ?? new Date()).toISOString();
  const entry: RunLockHolder = isOverlap ? { pid, reason, at } : { pid };
  const nextMissionHolders = [...missionLive.filter((h) => h.pid !== pid), entry];
  const nextGoalHolders = goalPath ? [...goalLive.filter((h) => h.pid !== pid), entry] : undefined;

  try {
    mkdirSync(lockDir(opts), { recursive: true });
    if (missionLive.length === 0) {
      const fd = openSync(missionPath, 'wx', 0o600);
      try { writeFileSync(fd, JSON.stringify({ holders: nextMissionHolders })); }
      catch (error) { try { unlinkSync(missionPath); } catch { /* best effort */ } throw error; }
      finally { closeSync(fd); }
    } else writeFileSync(missionPath, JSON.stringify({ holders: nextMissionHolders }));
    if (goalPath && nextGoalHolders) {
      try {
        writeFileSync(goalPath, JSON.stringify({ holders: nextGoalHolders }), goalLive.length === 0 ? { flag: 'wx', mode: 0o600 } : undefined);
      } catch (err) {
        // Roll back missionPath if goalPath write failed so we never leave a half-acquired lock.
        try {
          if (missionLive.length === 0) rmSync(missionPath, { force: true });
          else writeFileSync(missionPath, JSON.stringify({ holders: missionLive }));
        } catch { /* fail-soft */ }
        throw err;
      }
    }
    if (isOverlap) {
      const record: OverlapRecord = {
        missionId,
        ...(normalizedGoal ? { goal: normalizedGoal } : {}),
        pid,
        reason,
        activePids,
        at,
      };
      appendFileSync(overlapRecordsPath(opts), `${JSON.stringify(record)}\n`);
      opts?.onOverlap?.(record);
    }
    return true;
  } catch { return false; }
}

function releaseOneLock(p: string, explicitPid: number | undefined): void {
  if (!existsSync(p)) return;
  try {
    const holders = parseHolders(readFileSync(p, 'utf8'));
    if (holders.length <= 1 && explicitPid === undefined) {
      rmSync(p, { force: true });
      return;
    }
    const targetPid = explicitPid ?? process.pid;
    const remaining = holders.filter((h) => h.pid !== targetPid);
    if (remaining.length === 0) rmSync(p, { force: true });
    else writeFileSync(p, JSON.stringify({ holders: remaining }));
  } catch { /* fail-soft */ }
}

/** 락 해제 — 해당 pid 보유분 제거(마지막 보유자면 파일 삭제, fail-soft). run-mission 종료 경로에서 항상 호출. */
export function releaseRunLock(missionId: string, opts?: RunLockOpts): void {
  releaseOneLock(runLockPath(missionId, opts), opts?.pid);
  const normalizedGoal = opts?.goal?.trim();
  if (normalizedGoal) releaseOneLock(goalRunLockPath(normalizedGoal, opts), opts?.pid);
}

export interface HqBranchRecord {
  readonly branch: string;
  readonly host: string;
  readonly missionId?: string;
  readonly source: 'ledger-batch' | 'ledger-goal' | 'mission-inbox';
}

export type HqBranchReadResult =
  | { readonly ok: true; readonly records: readonly HqBranchRecord[] }
  | { readonly ok: false; readonly error: string };

export interface BranchAdmissionOpts {
  readonly branch: string;
  readonly host?: string;
  readonly missionId?: string;
  readonly hqDir?: string;
  readonly override?: boolean;
  readonly overrideReason?: string;
  readonly readHqRecords?: (hqDir: string) => HqBranchReadResult;
}

export type BranchAdmissionResult =
  | { readonly ok: true; readonly overridden: false }
  | { readonly ok: true; readonly overridden: true; readonly reason: string; readonly conflict: HqBranchRecord }
  | { readonly ok: false; readonly code: 'duplicate-branch' | 'override-reason-required' | 'hq-records-unreadable' | 'invalid-branch'; readonly reason: string; readonly conflict?: HqBranchRecord };

export function defaultHqConductorDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.ELANOUS_HQ_CONDUCTOR_DIR?.trim();
  if (explicit) return explicit;
  return join(elanousStateRoot(), 'loop-agents', 'fleet-conductor');
}

export function branchOverrideFromEnv(env: NodeJS.ProcessEnv = process.env): { override: boolean; overrideReason?: string } {
  const raw = env.ELANOUS_MISSION_BRANCH_OVERRIDE?.trim().toLowerCase();
  const overrideReason = env.ELANOUS_MISSION_BRANCH_OVERRIDE_REASON;
  const override = raw === '1' || raw === 'true' || raw === 'yes' || overrideReason !== undefined;
  return { override, ...(overrideReason !== undefined ? { overrideReason } : {}) };
}

function currentHostName(): string {
  return (process.env.ELANOUS_MISSION_HOST?.trim() || hostname().split('.')[0] || 'localhost').trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Read active branch claims from authoritative HQ conductor records (ledger.json + mission-inbox.jsonl). */
export function readHqBranchRecords(hqDir: string): HqBranchReadResult {
  const ledgerPath = join(hqDir, 'ledger.json');
  const inboxPath = join(hqDir, 'mission-inbox.jsonl');
  const endedMissionIds = new Set<string>();
  const placedMissionIds = new Set<string>();
  const records: HqBranchRecord[] = [];

  if (existsSync(ledgerPath)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    } catch (error) {
      return { ok: false, error: `could not read HQ ledger.json: ${error instanceof Error ? error.message : String(error)}` };
    }
    const ledger = asRecord(parsed);
    if (!ledger) return { ok: false, error: 'could not read HQ ledger.json: expected JSON object' };
    if (ledger.batches !== undefined) {
      const batches = asRecord(ledger.batches);
      if (!batches) return { ok: false, error: 'could not read HQ ledger.json: batches must be an object' };
      for (const rawBatch of Object.values(batches)) {
        const batch = asRecord(rawBatch);
        if (!batch) continue;
        const missionId = nonEmptyString(batch.missionId);
        if (missionId && batch.state !== 'placed') endedMissionIds.add(missionId);
        if (batch.state !== 'placed') continue;
        if (missionId) placedMissionIds.add(missionId);
        const adopted = asRecord(batch.adopted);
        const repairTarget = asRecord(batch.repairTarget);
        const gatewayRepair = asRecord(batch.gatewayRepair);
        const branch = nonEmptyString(adopted?.branch) ?? nonEmptyString(repairTarget?.branch) ?? nonEmptyString(gatewayRepair?.branch);
        const host = nonEmptyString(batch.host);
        if (branch && host) {
          records.push({ branch, host, ...(missionId ? { missionId } : {}), source: 'ledger-batch' });
        }
      }
    }
    if (ledger.goals !== undefined) {
      const goals = asRecord(ledger.goals);
      if (!goals) return { ok: false, error: 'could not read HQ ledger.json: goals must be an object' };
      for (const rawGoal of Object.values(goals)) {
        const goal = asRecord(rawGoal);
        if (!goal || !['placed', 'ship', 'autopsy', 'outer-check'].includes(String(goal.status ?? ''))) continue;
        const ship = asRecord(goal.ship);
        const clockHead = asRecord(goal.clockHead);
        const branch = nonEmptyString(ship?.branch) ?? nonEmptyString(clockHead?.branch);
        const host = nonEmptyString(goal.host);
        if (branch && host) {
          records.push({ branch, host, source: 'ledger-goal' });
        }
      }
    }
  }

  if (existsSync(inboxPath)) {
    let text: string;
    try {
      text = readFileSync(inboxPath, 'utf8');
    } catch (error) {
      return { ok: false, error: `could not read HQ mission-inbox.jsonl: ${error instanceof Error ? error.message : String(error)}` };
    }
    for (const rawLine of text.split('\n').filter(line => line.trim().length > 0)) {
      let rowParsed: unknown;
      try {
        rowParsed = JSON.parse(rawLine);
      } catch (error) {
        return { ok: false, error: `could not read HQ mission-inbox.jsonl: malformed line (${error instanceof Error ? error.message : String(error)})` };
      }
      const row = asRecord(rowParsed);
      if (!row) return { ok: false, error: 'could not read HQ mission-inbox.jsonl: line must be an object' };
      const missionId = nonEmptyString(row.missionId);
      if (missionId && endedMissionIds.has(missionId)) continue;
      if (!(missionId && placedMissionIds.has(missionId)) && registrationOver(row.at, REGISTRATION_UNSEEN_MS)) continue;
      const branch = nonEmptyString(row.branch);
      const host = nonEmptyString(row.host);
      if (branch && host) {
        records.push({ branch, host, ...(missionId ? { missionId } : {}), source: 'mission-inbox' });
      }
    }
  }

  return { ok: true, records };
}

/** Consult HQ records before mission execution: block cross-server duplicate branches unless an explicit override provides a non-empty reason. */
export function admitMissionBranch(opts: BranchAdmissionOpts): BranchAdmissionResult {
  const branch = opts.branch.trim();
  if (!branch) return { ok: false, code: 'invalid-branch', reason: 'Branch name must not be empty' };
  const host = (opts.host ?? currentHostName()).trim();
  const reason = opts.overrideReason?.trim() ?? '';
  if (opts.override && reason.length === 0) {
    return { ok: false, code: 'override-reason-required', reason: 'Intentional duplicate-branch override requires a non-empty reason' };
  }
  const hqDir = opts.hqDir ?? defaultHqConductorDir();
  const read = (opts.readHqRecords ?? readHqBranchRecords)(hqDir);
  if (!read.ok) {
    return { ok: false, code: 'hq-records-unreadable', reason: read.error };
  }
  const conflict = read.records.find(record => {
    if (record.branch !== branch) return false;
    if (opts.missionId && record.missionId === opts.missionId && record.host === host) return false;
    // Its batch may have ended so long ago that it left the ledger.
    if (record.source === 'mission-inbox' && record.missionId && endedRows(hqDir, { words: [JSON.stringify(record.missionId)] }).some(b => b.missionId === record.missionId)) return false;
    return true;
  });
  if (!conflict) return { ok: true, overridden: false };
  if (opts.override && reason.length > 0) {
    return { ok: true, overridden: true, reason, conflict };
  }
  return {
    ok: false,
    code: 'duplicate-branch',
    reason: `Branch "${branch}" is already in use on server "${conflict.host}" (${conflict.source}${conflict.missionId ? ` · mission ${conflict.missionId}` : ''}); provide an explicit override with a non-empty reason to proceed`,
    conflict,
  };
}

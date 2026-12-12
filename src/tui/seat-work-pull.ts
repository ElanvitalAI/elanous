// ── SEAT-WORK-PULL 배선층 (OP #139787 · 0.3.35 P0) ──
// 자리가 IDLE 이고 맡은 일이 없으면: 로스터 큐에서 다음 칸을 당겨 그 칸 본문·판정식과 함께
// 턴을 연다. 칸 본문은 큐 노티스(source 'work-pull')로, 턴 개시는 idle 문(queueWake) inject 로.
// «일감 0» 은 큐 조회 결과 근거 줄로만 — 노티스·inject 없이 상태 카드행으로 돌아간다.
//
// KNOCK-USES-WORK-NEXT (OP 11-25 20:4x): 당기기는 `eln work next` 와 같은 함수 하나다 — liveWorkNext(seat)
// (현재 판 먼저 · claimable 0 일 때만 다음 판 · WORK-NEXT-CURRENT-BOARD-FIRST). 옛 유닛층(seat-loop/work-pull.ts · «내 칸·주인 없음» 만 보던 별도 큐 조회)은 지웠다:
// 리더 보유 칸·타 스페이스 P0 풀·판정 자리 분리·막힘 칸 재제안이 노크에도 그대로 적용된다.
// 이 모듈은 그 결과를 TUI 큐·idle 문에 잇는 배선일 뿐이고, 감시 지점(entry.ts idle 문 옆)에서 만들어 idle 마다 부른다.

import { listChecklist } from '../release-loop/checklist.js';
import { workingBoardVersion } from '../release-loop/working-version.js';
import { workNext, type WorkNextDeps, type WorkNextResult } from '../steward/space/work-next.js';
import { liveWorkNext } from '../kit/work-pull/board-walk-live.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { wireWorkPullKnock, type PullGateVerdict } from './work-pull-knock.js';
import { hqWorkCellsSync, remoteHandHqEln } from '../kit/remote-hand/hq-ledger.js';
import { liveSeatWaitingOn, waitingOnLine, type WaitingOnChildren } from '../worker/waiting-on-children.js';

/** 판 칸의 얇은 모양 — goal-drive(handCellState)·ledgerFingerprint 가 읽는다. */
export interface WorkCell { id: string; title: string; status: string; owner: string | null; priority: string }

/** 노크 pull 결과 — claimed(턴을 여는 칸 본문) | no-work(work-next 근거 줄). */
export type KnockPullResult =
  | { kind: 'claimed'; wip?: true; cell: { id: string }; turnOpensWith: string }
  | { kind: 'no-work'; evidence: string };

export interface SeatWorkPullDeps {
  /** 당기는 자리. */
  seat: string;
  /** 자리가 바쁜지 — busy 면 당기지 않는다(SEAT-OPERATING-CONTRACT: 진행 중 턴은 스스로 지킨다). */
  busy: () => boolean;
  /** pull 구현(주입용) — 없으면 workNext(seat, workNextDeps(seat)). */
  pull?: (seat: string) => KnockPullResult;
  /** work-next deps 공급(시험 우주 주입 · 그 판 하나) — 없으면 `eln work next` 와 같은 liveWorkNext(판 걷기). */
  workNextDeps?: (seat: string) => WorkNextDeps;
  /** WIP-CONTINUE 15 분 기록(시험 주입) — 없으면 상태 루트 파일. */
  wipStore?: WipKnockStore;
  /** REMOTE-HAND-KNOCK-HQ — a remote hand's HQ wrapper (`.hq-bin/eln`) · absent = env ELANOUS_HQ_ELN · neither = this host's board. */
  hqEln?: string;
  /** Run the HQ wrapper (시험 주입) — absent = spawnSync. */
  runHq?: HqRun;
  now?: () => number;
  /** SUBAGENT-WIP-INVISIBLE — this seat's live children in the registry (시험 주입) · absent = this host's registry · null = unreadable. */
  waitingOn?: (seat: string) => WaitingOnChildren | null;
  /** 큐 노티스 삽입 — entry.ts 의 queue.enqueueNotice. */
  enqueueNotice: (text: string, source: 'work-pull') => unknown;
  /** idle 문 두드리기 — entry.ts 의 injectKey. */
  injectKey: (key: unknown) => void;
  /** idle 문 키 — entry.ts 의 queueWake 센티널(객체 정체성으로 문을 식별). */
  queueWake: unknown;
}

/** REMOTE-HAND-HQ-STATE — a remote hand's HQ board read, at most once a minute (goal-drive · hand-block-pull · fingerprint).
 *  `next` = the earliest time HQ is asked again: 60 s after a read · after a failure 60 s doubling to 5 min (an HQ outage never
 *  holds the TUI on a 20 s ssh wait call after call). */
let hqCellsCache: { hq: string; cells: WorkCell[]; next: number; failures: number } | null = null;

/** A remote hand's working-board cells from HQ (cached · HQ silent → the last HQ read, else [] · retries back off). Test seam: run. */
export function hqChecklistCells(hqEln: string, now = Date.now(), run?: Parameters<typeof hqWorkCellsSync>[1]): WorkCell[] {
  const held = hqCellsCache?.hq === hqEln ? hqCellsCache : null;
  if (held && now < held.next) return held.cells;
  const rows = hqWorkCellsSync(hqEln, run);
  if (rows === null) {
    const failures = (held?.failures ?? 0) + 1;
    // Source: goal-drive's 60 s cell window, doubled per failure up to 5 min — an outage costs one 20 s wait per window, not per call.
    hqCellsCache = { hq: hqEln, cells: held?.cells ?? [], failures, next: now + Math.min(60_000 * 2 ** (failures - 1), 300_000) };
    return hqCellsCache.cells;
  }
  const cells = rows.filter((c): c is WorkCell => typeof (c as WorkCell | null)?.id === 'string' && typeof (c as WorkCell).status === 'string');
  // Source: goal-drive already re-reads cells every 60 s (entry.ts handPull) — the same window keeps one HQ read per minute.
  hqCellsCache = { hq: hqEln, cells, failures: 0, next: now + 60_000 };
  return cells;
}

/** 일하는 판(WORK-NEXT-AFTER-CUT · 컷 끝난 판이면 다음 예정 판) → WorkCell 매핑(owner 없음=null · priority 없음=P2 · 판 읽기 실패 시 빈 배열).
 *  REMOTE-HAND-HQ-STATE — a remote hand reads HQ's working board (its own host's board is not the federation's). */
export function checklistCells(): WorkCell[] {
  const hq = remoteHandHqEln();
  if (hq) return hqChecklistCells(hq);
  try {
    return listChecklist(workingBoardVersion()).items.map((item) => ({
      id: item.id,
      title: item.title,
      status: item.status,
      owner: item.owner ?? null,
      priority: item.priority ?? 'P2',
    }));
  } catch {
    return [];
  }
}

/** WIP-CONTINUE — one internal «continue your cell» turn per cell per 15 min (persisted across restarts). */
export const WIP_CONTINUE_EVERY_MS = 15 * 60_000;

/** Persisted «last wip-continue knock» per seat·cell — `<state>/steward/wip-continue-knocks.json`. */
export interface WipKnockStore { readonly last: (key: string) => number | undefined; readonly mark: (key: string, at: number) => void }

export function fileWipKnockStore(path = join(effectiveInstanceRoot(), 'steward', 'wip-continue-knocks.json')): WipKnockStore {
  const read = (): Record<string, number> => { try { return JSON.parse(readFileSync(path, 'utf8')) as Record<string, number>; } catch { return {}; } };
  return {
    last: (key) => { const v = read()[key]; return typeof v === 'number' ? v : undefined; },
    mark: (key, at) => {
      const rows = read(); rows[key] = at;
      for (const k of Object.keys(rows)) if (at - rows[k]! > 24 * 3_600_000) delete rows[k];
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(`${path}.tmp`, JSON.stringify(rows)); renameSync(`${path}.tmp`, path);
    },
  };
}

export const wipContinueTurn = (cellId: string, line: string): string =>
  `[SEAT-WORK-PULL · wip-continue] continue your cell ${cellId}: take the next step toward its done-when. `
  + `If it is already done on main (PR merged / evidence exists) close it green with that evidence. `
  + `If it is blocked → \`eln work block ${cellId} --on <seat> --reason <why>\` then \`eln work next\`. (${line})`;

/**
 * work-next 결과 → 노크 결과. code 0 = 새 claim · code 4 = 내 ACTIVE 칸(WIP 1) — idle 이면 «계속» 턴 하나,
 * 같은 자리·칸은 15 분에 한 번(영속) · code 3 = «일감 0» ⊕ work-next 근거 분해.
 */
export function knockResultOf(r: WorkNextResult & { readonly version?: string; readonly versionReason?: string; readonly tried?: readonly string[] }, seat: string, wip: { store: WipKnockStore; now: number }): KnockPullResult {
  if (r.code === 0) {
    const lend = r.lentTo ? ` · pool.lend → ${r.lentTo}` : '';
    // WORK-NEXT-CURRENT-BOARD-FIRST — a cell from a later board names its board (the hand's checklist writes go there).
    const board = r.version && (r.tried?.length ?? 0) > 1 ? ` · board ${r.version} (${r.versionReason ?? 'fallthrough'})` : '';
    return { kind: 'claimed', cell: { id: r.cell.id }, turnOpensWith: `[SEAT-WORK-PULL · eln work next] ${r.line}${lend}${board}` };
  }
  // SUBAGENT-WIP-INVISIBLE — HQ's «continue · waiting on N subagents» carries no cell: no turn, the line only.
  if (r.code === 4 && !(r as { cell?: unknown }).cell) return { kind: 'no-work', evidence: r.line };
  if (r.code === 4) {
    const key = `${seat.toUpperCase()}:${r.cell.id}`;
    let last: number | undefined;
    try { last = wip.store.last(key); } catch { last = undefined; }
    if (last !== undefined && wip.now - last < WIP_CONTINUE_EVERY_MS) return { kind: 'no-work', evidence: `${r.line} (wip-continue knocked ${Math.round((wip.now - last) / 60_000)} min ago)` };
    try { wip.store.mark(key, wip.now); } catch { /* an unwritable store only risks one extra knock */ }
    return { kind: 'claimed', wip: true, cell: { id: r.cell.id }, turnOpensWith: wipContinueTurn(r.cell.id, r.line) };
  }
  return { kind: 'no-work', evidence: r.breakdown ? `${r.line} — ${r.breakdown}` : r.line };
}

/** Run argv → {status, stdout, stderr} (the remote hand's HQ wrapper). */
export type HqRun = (argv: readonly string[]) => { status: number | null; stdout: string; stderr: string };

const liveHqRun: HqRun = (argv) => {
  // Source: one `eln work next` on HQ (board walk ⊕ two child reads under their own #40619 deadlines) ⊕ the ssh hop (ConnectTimeout 8) —
  // 90 s bounds both with room; past it this knock reads «일감 조회 실패» and the next idle knocks again.
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: 90_000 });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
};

/**
 * REMOTE-HAND-KNOCK-HQ (대표 11-30 05:3x «손 스케일링 동작하는지») — a remote hand's idle knock pulls from HQ, not from this
 * host. Live 11-29: 82 hands opened on minim5 knocked `liveWorkNext` in process → that host's empty board («board 0») every
 * minute → no turn, no HQ work-next row → the first-turn readback (HQ ledger) closed and quarantined all 82. The tab's shell
 * calls went through the `.hq-bin` wrapper; the in-process knock did not. Here the knock runs the same wrapper
 * (`<hq-bin>/eln work next --json --seat <seat>`) so the claim, its fed-state rows and the readback all live on HQ.
 * Exit 0 · 3 · 4 with the JSON line = the work-next result · anything else throws (the knock reads «일감 조회 실패»).
 */
export function hqWorkNext(seat: string, hqEln: string, run: HqRun = liveHqRun): WorkNextResult {
  const r = run([hqEln, 'work', 'next', '--json', '--seat', seat]);
  const last = r.stdout.trim().split('\n').pop() ?? '';
  let parsed: unknown;
  try { parsed = JSON.parse(last); } catch { parsed = undefined; }
  const code = (parsed as { code?: unknown } | undefined)?.code;
  if ((r.status === 0 || r.status === 3 || r.status === 4) && (code === 0 || code === 3 || code === 4)) return parsed as WorkNextResult;
  throw new Error(`HQ work next exit ${r.status}: ${(r.stderr || r.stdout).trim().slice(0, 120)}`);
}

/**
 * 배선 팩토리 — 반환된 함수를 자리 idle 감시 지점에서 부른다.
 * busy → null(당기지 않음). claimed → 칸 본문 노티스 + queueWake inject 1회. no-work → 근거 줄.
 */
export function createSeatWorkPull(deps: SeatWorkPullDeps): () => { claimed: string; wip?: true } | { noWork: string } | null {
  // WORK-NEXT-CURRENT-BOARD-FIRST — live = the same board walk as `eln work next` (an injected deps = that one board).
  // REMOTE-HAND-KNOCK-HQ — a remote hand (its HQ wrapper named) pulls from HQ; every other seat walks this host's boards.
  const hqEln = deps.hqEln ?? (process.env.ELANOUS_HQ_ELN?.trim() || undefined);
  const pull = deps.pull ?? ((seat: string) => knockResultOf(deps.workNextDeps ? workNext(seat, deps.workNextDeps(seat), { handPull: true }) : hqEln ? hqWorkNext(seat, hqEln, deps.runHq) : liveWorkNext(seat), seat,
    { store: deps.wipStore ?? fileWipKnockStore(), now: (deps.now ?? Date.now)() }));
  const waitingOn = deps.waitingOn ?? ((seat: string) => liveSeatWaitingOn(seat, (deps.now ?? Date.now)()));
  return () => {
    if (deps.busy()) return null;
    // SUBAGENT-WIP-INVISIBLE — a seat waiting on its own live subagents is working: no claim, no turn (an unreadable
    // registry = not waiting · the pull goes on as before).
    let waiting: WaitingOnChildren | null = null;
    try { waiting = waitingOn(deps.seat); } catch { waiting = null; }
    if (waiting && waiting.waitingOn > 0) return { noWork: waitingOnLine(waiting) };
    let result: KnockPullResult;
    try { result = pull(deps.seat); } catch (error) { return { noWork: `일감 조회 실패 — ${error instanceof Error ? error.message : String(error)}` }; }
    if (result.kind === 'claimed') {
      deps.enqueueNotice(result.turnOpensWith, 'work-pull');
      deps.injectKey(deps.queueWake);
      return result.wip ? { claimed: result.cell.id, wip: true } : { claimed: result.cell.id };
    }
    return { noWork: result.evidence };
  };
}

/** 마운트 deps — entry.ts 탑재 지점이 닫는 값들(시험은 pullDeps 로 유닛층만 교체 주입). */
export interface SeatWorkPullMountDeps {
  /** detectSeat 결과 — null(자리 아님)이면 마운트 자체를 안 한다(사람 대화 TUI 는 당기지 않는다). */
  readonly seat: string | null;
  readonly busy: () => boolean;
  /** SEAT-NOTICE-BOOT-RACE — 자리 사람의 첫 턴 전엔 pull 조차 부르지 않는다(노크층 게이트와 같은 규칙). */
  readonly personTurnStarted: () => boolean;
  /** PULL-KNOCK-HAND-GATE — 있으면 이 판정이 문을 연다(사람 턴 ∨ 턴 끝남 ∨ 손 자리 90 s 정착). entry.ts 가 boot-wake 와 같은 판정을 준다. */
  readonly gate?: () => PullGateVerdict;
  /** 큐 노티스 삽입 — entry.ts 가 queue.enqueueNotice(text, 'work-pull', …) 로 닫는다(source 는 여기 고정). */
  readonly enqueueNotice: (text: string) => unknown;
  readonly injectKey: (key: unknown) => void;
  readonly queueWake: unknown;
  /** 시험 주입 — 유닛층 pull·판 읽기·claim DB 격리 교체. */
  readonly pullDeps?: Partial<Pick<SeatWorkPullDeps, 'pull' | 'workNextDeps' | 'wipStore' | 'now' | 'waitingOn'>>;
  readonly intervalMs?: number;
  readonly schedule?: (fire: () => void, intervalMs: number) => () => void;
  readonly log?: (event: string, data?: Record<string, unknown>) => void;
  /** HAND-TAB-ONE-CONTRACT ⓓ — is this a judge seat on the seat contract? Absent = seat-roles.yaml (kind judge). */
  readonly isJudgeSeat?: (seat: string) => boolean;
  /** SEAT-WORK-PULL-SKIP-COORDINATOR — is this a non-pool coordinator seat (`kind: coordinator`, `pool: false`)? Absent = seat-roles.yaml. */
  readonly isCoordinatorSeat?: (seat: string) => boolean;
  /** Optional injected seat-roles loader (defaults to `liveSeatRoles`). */
  readonly loadSeatRoles?: () => {
    readonly policy: import('../kit/seat-area/index.js').SeatRolesPolicy;
    readonly source: 'yaml' | 'legacy';
    readonly error?: string;
  };
}

/** The knock cadence: work-pull.yaml `knock` (interval ⊕ «일감 0» backoff cap) · an explicit interval (tests) = that interval,
 *  no backoff · unreadable policy = the pre-policy 60 s. */
export function knockCadence(explicitMs: number | undefined): { intervalMs: number; emptyBackoffMaxMs?: number } {
  if (explicitMs !== undefined) return { intervalMs: explicitMs };
  try {
    const wp = require('../kit/work-pull/policy.js') as typeof import('../kit/work-pull/policy.js');
    const k = wp.livePullPolicy().policy.knock ?? wp.KNOCK_DEFAULT;
    return { intervalMs: k.intervalMs, emptyBackoffMaxMs: k.emptyBackoffMaxMs };
  } catch { return { intervalMs: 60_000 }; }
}

/** The live judge test: the seat's seat-roles.yaml rule is kind judge (JUD* · REVIEW*). Unreadable = not a judge. */
export function liveIsJudgeSeat(seat: string): boolean {
  try {
    const sa = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
    return sa.seatRuleOf(seat, sa.liveSeatRoles().policy).rule.kind === 'judge';
  } catch { return false; }
}

/** SEAT-WORK-PULL-SKIP-COORDINATOR — is this a non-pool coordinator seat on seat-roles.yaml (`kind: coordinator` && `pool: false`, e.g. OP · TC)? Legacy/unreadable fallback emits onReadError and returns false. */
export function liveIsCoordinatorSeat(
  seat: string,
  deps?: {
    readonly loadSeatRoles?: () => {
      readonly policy: import('../kit/seat-area/index.js').SeatRolesPolicy;
      readonly source: 'yaml' | 'legacy';
      readonly error?: string;
    };
    readonly onReadError?: (error: unknown) => void;
  },
): boolean {
  try {
    const sa = require('../kit/seat-area/index.js') as typeof import('../kit/seat-area/index.js');
    const roles = (deps?.loadSeatRoles ?? sa.liveSeatRoles)();
    if (roles.source === 'legacy' || roles.error) {
      deps?.onReadError?.(roles.error ?? 'seat-roles legacy fallback');
      return false;
    }
    const { rule } = sa.seatRuleOf(seat, roles.policy);
    return rule.kind === 'coordinator' && rule.pool === false;
  } catch (error) {
    deps?.onReadError?.(error);
    return false;
  }
}

/**
 * entry.ts 탑재 조립(part 4 · OP #139787): 배선층 pull(createSeatWorkPull) + 주기 노크(wireWorkPullKnock)를
 * 한 번에 묶는다. 반환은 stop(해제) — 자리가 아니면 null(아무 배선도 없음). busy/claimed/no-work 해석은
 * 배선층이, 사람 첫 턴 게이트와 주기는 노크층이 맡는다.
 */
export function mountSeatWorkPull(deps: SeatWorkPullMountDeps): (() => void) | null {
  if (deps.seat === null) return null;
  // HAND-TAB-ONE-CONTRACT ⓓ — a judge seat never knocks on the maker board: its queue is the review queue (claimedBy), and
  // the maker ≠ judge rule left every knock empty (11-28/29: JUD-3/B/C · REVIEW-1 ≈ 900–1,000 empty pulls a day each — ~40%
  // of all pull noise). `eln work next` by hand still answers a judge with judge-space cells.
  if ((deps.isJudgeSeat ?? liveIsJudgeSeat)(deps.seat)) { deps.log?.('work-pull.skipped', { seat: deps.seat, reason: 'judge-seat' }); return null; }
  // SEAT-WORK-PULL-SKIP-COORDINATOR — a non-pool coordinator seat (`kind: coordinator`, `pool: false`, e.g. TC · OP) routes
  // work rather than pulling hand cells; mounting periodic knocks on its TUI misfired wip-continue turns on its board cells.
  const isCoord = deps.isCoordinatorSeat ?? ((s: string) => liveIsCoordinatorSeat(s, {
    ...(deps.loadSeatRoles ? { loadSeatRoles: deps.loadSeatRoles } : {}),
    onReadError: (error) => deps.log?.('work-pull.coordinator-check-failed', { seat: s, error: error instanceof Error ? error.message : String(error) }),
  }));
  if (isCoord(deps.seat)) { deps.log?.('work-pull.skipped', { seat: deps.seat, reason: 'coordinator-seat' }); return null; }
  const pull = createSeatWorkPull({
    seat: deps.seat,
    busy: deps.busy,
    enqueueNotice: (text, _source) => deps.enqueueNotice(text),
    injectKey: deps.injectKey,
    queueWake: deps.queueWake,
    ...(deps.pullDeps ?? {}),
  });
  return wireWorkPullKnock({
    pull,
    seat: deps.seat,
    personTurnStarted: deps.personTurnStarted,
    ...(deps.gate === undefined ? {} : { gate: deps.gate }),
    // WORK-NEXT-NO-SIDE-LS-CHILD ② — the knock cadence is policy (work-pull.yaml `knock`), the test interval wins.
    ...knockCadence(deps.intervalMs),
    schedule: deps.schedule,
    log: deps.log,
  });
}

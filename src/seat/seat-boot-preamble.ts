// 🪪 L1 시작 부트 — 새 세션 첫 턴 앞에 «자리 부트 카드»를 자동으로 싣는다 (TUI-SESSION-BOOT · 2026-10-14).
//
// S: `~/elanous-hq/seats/OP` 에서 TUI 를 다시 띄우면 미읽은 우편·HANDOFF·예약을 모른 채 시작했고,
//    사람이 `eln seat boot OP` 를 손으로 돌려 붙여 넣어야 했다(PLAN-tui-self-awareness §A L1).
// A: 대화마다 «한 번» 카드를 만들어(대화 시작 스냅샷) 그 대화의 매 턴 preamble 에 같은 문면으로 싣는다.
//    - 자리 판정: src/seat/seat-identity.ts 한 문(cwd `seats/<자리>` → ELANOUS_TRACK → ELANOUS_SEAT → 등록부 els 칸 → COORD_ID). 못 정하면 주입 0 · seat-state 폴더는 입력 아님.
//    - 재료: `seat/seat-boot-card.ts` 의 `collectSeatBootSections`·`renderSeatBootCard`(contextNow 절은 생략 —
//      턴 경로에서 컨텍스트 버스를 읽지 않는다).
//    - 대시보드의 ACP sessionId 는 TUI 수명 내내 같다 ⇒ `/session new`·`/session clear` 는
//      `startSeatBootConversation` 으로 카드 캐시를 비워 «새 대화 = 새 카드»를 만든다.
// 관측: `dashboard.seat-boot` card-injected / card-skipped / conversation-start / memory-recall(직전 인계 회상 한 줄).

import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { LLMMessage } from '../llm/types.js';
import { debug, redactSecretText } from '../debug/log.js';
import { buildSeatRoleCardBlock } from './seat-role-card.js';
import { SEAT_FIRST_ANSWER_LINE, SEAT_NO_CAUSE_CONTINUE } from './seat-turn-prose.js';
export { SEAT_FIRST_ANSWER_LINE, SEAT_ZERO_WORK_CONTINUE } from './seat-turn-prose.js';
import { collectSeatBootSections, renderSeatBootCard } from './seat-boot-card.js';
import { defaultMsgStorePath } from '../msg/msg-store.js';
import {
  buildCommonMemoryIndexBlock, buildSeatMemoryIndexBlock, extractLinkedMemoryFiles, memoryCoherenceCardId,
  readSeatMemoryIndex, seatMemoryDir, seatMemoryIndexFiles, seatMemoryLedgerRoot, SEAT_MEMORY_INDEX_FILE,
} from '../seat-memory/seat-memory.js';
import {
  coherenceDirectoryDbPath, latestPendingInvalidationId, openMemoryCoherenceDirectory,
  releaseActorHolds, safeLoadMemoryCoherencePolicy, syncActorCardHolds,
} from '../seat-memory/coherence-directory.js';
import { traceMemoryRecall } from '../seat-memory/memory-trace.js';
import { gitWorktreeRoots, resolveMemoryStore, type MemoryStore } from '../seat-memory/memory-store.js';
import { buildActiveDirectivesBlock } from '../directives/active-directives-block.js';
import { readOpOpsRulesBootPrompt, readOpRolePackBootPrompt, readSeatHandoffBootPrompt, type OpBootRulesDeps } from './seat-handoff-boot.js';
import { resolveSeatIdentity, type SeatIdentitySource } from './seat-identity.js';
import { liveSeatRoles, seatRuleOf } from '../kit/seat-area/index.js';
import { isOpFaceSeat } from './director-seat.js';

export interface SeatDetection {
  seat: string;
  /** Which identity fact named the seat (src/seat/seat-identity.ts order) — `cwd` · `coord-id` keep their old names. */
  source: 'cwd' | 'coord-id' | 'env-track' | 'env-seat' | 'registry';
}

const DETECTION_SOURCE: Record<SeatIdentitySource, SeatDetection['source']> = {
  'cwd:seats': 'cwd', 'env:ELANOUS_TRACK': 'env-track', 'env:ELANOUS_SEAT': 'env-seat', 'registry:els-pane': 'registry', 'env:COORD_ID': 'coord-id',
};

const DETECTION_LABEL: Record<SeatDetection['source'], string> = { cwd: 'cwd', 'coord-id': 'COORD_ID', 'env-track': 'ELANOUS_TRACK', 'env-seat': 'ELANOUS_SEAT', registry: 'seat-registry.json 의 els 칸' };

/** The seat of this cwd ⊕ env through the one identity door (src/seat/seat-identity.ts). 못 하면 null. */
export function detectSeat(cwd: string, env: NodeJS.ProcessEnv = process.env, home?: string): SeatDetection | null {
  // DEMO-FANOUT-LIVE-OP-SEAT: a pane els opened as another pane's worker child (ElsControl new) shares its parent's folder
  // but is not that seat — no seat boot, no seat loop, no seat mail identity (the door returns null for it).
  const id = resolveSeatIdentity({ cwd, env, ...(home ? { home } : {}) });
  return id ? { seat: id.seat, source: DETECTION_SOURCE[id.source] } : null;
}

/** 자리(무인) TUI 판정 — {@link detectSeat} 그대로. SEAT-IDENTITY-WITHOUT-SEAT-STATE (대표 11-30): `~/elanous-hq/seat-state/<자리>`
 *  폴더는 더 이상 입력이 아니다 — 폴더 없이 뜬 손 탭(11-30 HAND-03·04·11·13·16)도 자리로 등록되고 우편 감시가 붙는다.
 *  TUI 라우팅(TUI-H1-SEAT-GOALLOOP)이 «자리면 운영 지시를 goal loop 로» 가를 때 쓴다. 자리가 아니면 null(사람 대화 TUI). */
export function detectSeatTui(
  cwd: string,
  deps: { home?: string; env?: NodeJS.ProcessEnv } = {},
): SeatDetection | null {
  return detectSeat(cwd, deps.env ?? process.env, deps.home);
}

export interface SeatBootDeps {
  home?: string;
  msgPath?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  /** 자리 기억 저장소의 뿌리(시험) — 기본 `memoryStoreBaseRoot()`. 실제 폴더 = `<뿌리>/seats/<자리>` · `<뿌리>/projects/<저장소>`. */
  seatMemoryRoot?: string;
  /** 지시 색인 경로(시험) — 기본 `directiveDbPath()`. */
  directivesDbPath?: string;
  /** OP boot rule sources (test seams: pack/OPS-RULES paths and the reader). */
  opBootRules?: OpBootRulesDeps;
  /** Optional hook invoked during coherence hold registration (used by tests to inject concurrent mutations or transient sync failures). */
  onCoherenceSync?: (opts: { root: string; actorId: string; cardIds: readonly string[]; attempt: number }) => void;
}

/** 자리 세션의 자리 기억 저장소(OP-MEMORY-PARITY O6). 자리(무인) TUI 판정이 서야 한다 — 아니면 null. */
export function resolveSeatMemoryContext(cwd: string, deps: SeatBootDeps = {}): { seat: string; dir: string } | null {
  const detection = detectSeatTui(cwd, { ...(deps.home !== undefined ? { home: deps.home } : {}), ...(deps.env !== undefined ? { env: deps.env } : {}) });
  if (!detection) return null;
  return { seat: detection.seat, dir: seatMemoryDir(detection.seat, deps.seatMemoryRoot) };
}

/** 🧠 MEMORY-STORE-SPLIT — 이 세션이 쓰는 기억 저장소(자리 ⊕ 프로젝트). 전역 사용자 저장소면 null(전역 memory_save 그대로).
 *  세션 시작 색인·턴 회상·memory_save 도구가 CLI 와 «같은» 해석기(`resolveMemoryStore`)를 쓴다. */
export function resolveSessionMemoryStore(cwd: string, deps: SeatBootDeps = {}): { seat: string; dir: string; store: MemoryStore; commonDir?: string } | null {
  const store = resolveMemoryStore(cwd, {
    ...(deps.env !== undefined ? { env: deps.env } : {}),
    ...(deps.seatMemoryRoot !== undefined ? { baseRoot: deps.seatMemoryRoot } : {}),
  });
  if (store.kind === 'user') return null;
  // SEAT-COMMON-MEMORY — 본부 자리만 공통 층(`seats/_common`)을 읽는다. 일반 사용자는 프로젝트 저장소가 공통 역할.
  return { seat: store.label, dir: store.dir, store, ...(store.kind === 'seat' ? { commonDir: store.commonDir } : {}) };
}

/** 세션 시작 «살아 있는 지시» 블록 — OP 자리(원장 ⊕ 색인)와 일반 사용자 프로젝트(색인만). 그 밖 자리는 싣지 않는다. */
function activeDirectivesMessages(store: MemoryStore, deps: SeatBootDeps): LLMMessage[] {
  try {
    let block: string | null = null;
    if (store.kind === 'seat' && isOpFaceSeat(store.seat)) {
      const stateRoot = join(deps.home ?? homedir(), 'elanous-hq', 'seat-state'); // 부트 카드와 같은 자리 상태 뿌리 · 없으면 색인만
      block = buildActiveDirectivesBlock({ label: store.seat, seat: store.seat, ledgerDir: join(stateRoot, store.seat, 'directives') },
        deps.directivesDbPath !== undefined ? { dbPath: deps.directivesDbPath } : {});
    } else if (store.kind === 'project') {
      block = buildActiveDirectivesBlock({ label: store.repo.name, roots: gitWorktreeRoots(store.repo), ledgerDir: null },
        deps.directivesDbPath !== undefined ? { dbPath: deps.directivesDbPath } : {});
    }
    return block ? [{ role: 'system', content: block }] : [];
  } catch (error) {
    debug.log('memory', 'directives-block', { lines: 0, reason: 'error', error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

let ephemeralBootActorScope = `${process.pid}-${randomUUID().slice(0, 8)}`;

const rotateEphemeralBootActorScope = (): void => {
  ephemeralBootActorScope = `${process.pid}-${randomUUID().slice(0, 8)}`;
};

const coherenceActorId = (cwd: string, sessionId?: string): string => (
  sessionId ? `${cwd}::${sessionId}` : `${cwd}::ephemeral:${ephemeralBootActorScope}`
);

function releaseSessionCoherenceHolds(coherence?: { root: string; actorId: string }): void {
  if (!coherence || !existsSync(coherenceDirectoryDbPath(coherence.root))) return;
  try {
    const db = openMemoryCoherenceDirectory(coherence.root, safeLoadMemoryCoherencePolicy());
    try {
      releaseActorHolds(db, coherence.actorId);
    } finally {
      db.close();
    }
  } catch { /* fail-soft: hold cleanup never blocks session transitions */ }
}

function readLatestPendingInvalidationId(coherenceRoot: string, actorId: string): number {
  if (!existsSync(coherenceDirectoryDbPath(coherenceRoot))) return 0;
  try {
    const db = openMemoryCoherenceDirectory(coherenceRoot, safeLoadMemoryCoherencePolicy());
    try {
      return latestPendingInvalidationId(db, actorId);
    } finally {
      db.close();
    }
  } catch {
    return 0;
  }
}

function syncSessionCoherenceHolds(
  coherenceRoot: string,
  actorId: string,
  cardIds: readonly string[],
  upToInvalidationId: number | undefined,
  onSync?: SeatBootDeps['onCoherenceSync'],
  attempt = 0,
): boolean {
  try {
    onSync?.({ root: coherenceRoot, actorId, cardIds, attempt });
    if (!cardIds.length && !existsSync(coherenceDirectoryDbPath(coherenceRoot))) return true;
    const db = openMemoryCoherenceDirectory(coherenceRoot, safeLoadMemoryCoherencePolicy());
    try {
      syncActorCardHolds(db, { actorId, cardIds, upToInvalidationId });
      return true;
    } finally {
      db.close();
    }
  } catch (error) {
    // fail-soft: coherence tracking never blocks session boot, but mark unsynced for recovery on next turn
    debug.log('memory', 'coherence-sync-failed', {
      actorId,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

function buildMemoryIndexSnapshot(
  target: NonNullable<ReturnType<typeof resolveSessionMemoryStore>>,
  coherenceRoot: string,
  actorId: string,
  deps: SeatBootDeps,
): Pick<CardEntry, 'memoryIndex' | 'memoryIndexSnapshot' | 'coherence'> {
  let messages: LLMMessage[] = [];
  let memoryIndexSnapshot = { dir: target.dir, at: Date.now(), indexMtimeMs: memoryIndexMtimeMs(target.dir) };
  let holdsSynced = true;
  let dirtyAtMs = dirtyFlagMtimeMs(coherenceRoot);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const beforeOwnRaw = readSeatMemoryIndex(target.dir);
    const beforeCommonRaw = target.commonDir ? readSeatMemoryIndex(target.commonDir) : '';
    const upToInvalidationId = readLatestPendingInvalidationId(coherenceRoot, actorId);
    memoryIndexSnapshot = { dir: target.dir, at: Date.now(), indexMtimeMs: memoryIndexMtimeMs(target.dir) };
    const rendered = seatMemoryIndexMessagesWithCards(target.seat, target.dir, target.commonDir);
    messages = rendered.messages;
    holdsSynced = syncSessionCoherenceHolds(coherenceRoot, actorId, rendered.heldCards, upToInvalidationId, deps.onCoherenceSync, attempt);
    dirtyAtMs = dirtyFlagMtimeMs(coherenceRoot);
    const raced = readSeatMemoryIndex(target.dir) !== beforeOwnRaw || (target.commonDir ? readSeatMemoryIndex(target.commonDir) !== beforeCommonRaw : false);
    if (!raced) break;
    if (attempt === 1) holdsSynced = false;
  }
  return {
    memoryIndex: messages,
    memoryIndexSnapshot,
    coherence: { root: coherenceRoot, actorId, holdsSynced, syncedAtMs: dirtyAtMs ?? Date.now() },
  };
}

function dirtyFlagMtimeMs(coherenceRoot: string): number | null {
  try { return statSync(join(coherenceRoot, 'coherence-dirty.flag')).mtimeMs; } catch { return null; }
}

function refreshMemoryIndexIfInvalidated(cwd: string, cached: CardEntry, deps: SeatBootDeps): void {
  const coh = cached.coherence;
  if (!coh) return;
  const dirtyMtime = dirtyFlagMtimeMs(coh.root);
  const hasNewDirty = dirtyMtime !== null && dirtyMtime > coh.syncedAtMs;
  if (coh.holdsSynced && !hasNewDirty && readLatestPendingInvalidationId(coh.root, coh.actorId) <= 0) return;
  try {
    const target = resolveSessionMemoryStore(cwd, deps);
    if (!target) return;
    Object.assign(cached, buildMemoryIndexSnapshot(target, seatMemoryLedgerRoot(target.dir), coh.actorId, deps));
  } catch { /* fail-soft: leave previous snapshot if refresh fails */ }
}

/** 세션 시작 안정 구역 — 기억 색인(자리·프로젝트) · 살아 있는 지시. 대화마다 한 번 · 바이트 고정(단, 보유 카드가 무효화되면 다음 턴에 갱신). */
function sessionStartStable(cwd: string, deps: SeatBootDeps, actorId: string): Pick<CardEntry, 'memoryIndex' | 'directives' | 'memoryIndexSnapshot' | 'coherence'> {
  const target = resolveSessionMemoryStore(cwd, deps);
  if (!target) return { memoryIndex: [], directives: [] };
  const coherenceRoot = seatMemoryLedgerRoot(target.dir);
  return {
    ...buildMemoryIndexSnapshot(target, coherenceRoot, actorId, deps),
    directives: activeDirectivesMessages(target.store, deps),
  };
}

function memoryIndexMtimeMs(dir: string): number | null {
  try { return statSync(join(dir, SEAT_MEMORY_INDEX_FILE)).mtimeMs; } catch { return null; }
}

/** MEMORY-OBSERVABILITY — is this conversation's session-start memory index older than the store? A write or pin after the
 *  snapshot is NOT in the prompt until the next conversation (or the next process) — turn recall is the only path meanwhile. */
export function seatMemoryIndexStaleness(cwd: string): { staleIndex: boolean; indexAgeMs: number } | null {
  const snap = cardCache.get(cwd)?.memoryIndexSnapshot;
  if (!snap) return null;
  const now = memoryIndexMtimeMs(snap.dir);
  return { staleIndex: now !== null && (snap.indexMtimeMs === null || now > snap.indexMtimeMs), indexAgeMs: Math.max(0, Date.now() - snap.at) };
}

// 대화마다 한 장(작업 디렉터리별). 대시보드는 한 번에 한 대화이고 ACP sessionId 가 수명 내내 같으므로
// 세션 id 가 아니라 «대화 ⊕ cwd» 가 키다. 비우는 자리는 `startSeatBootConversation`(새 대화) 뿐 — 축출 없음.
// 첫 화면 한 줄(`describeSeatBoot`)과 턴 카드가 «같은 스냅샷»을 본다.
interface CardEntry {
  messages: LLMMessage[]; observed: Record<string, unknown>; memoryIndex?: LLMMessage[]; directives?: LLMMessage[];
  /** MEMORY-OBSERVABILITY — when the session-start index was taken and the store's MEMORY.md mtime at that moment. */
  memoryIndexSnapshot?: { dir: string; at: number; indexMtimeMs: number | null };
  /** MEMORY-COHERENCE-DIRECTORY — directory root, actor id, sync health, and dirty-fallback watermark. */
  coherence?: { root: string; actorId: string; holdsSynced: boolean; syncedAtMs: number };
}
const cardCache = new Map<string, CardEntry>();

export function resetSeatBootCacheForTest(): void {
  cardCache.clear();
  rotateEphemeralBootActorScope();
}

/** 🧭 의도 승격 흐름(TUI-SELFIMPLEMENT-UNDERUSE-MEASURE · 대표 10-22 «확인도 결국 하다 보면 원인이 나오고 자연스럽게
 *  구현이 나오게끔») — 10-22 prod 자리 세션 셋(UX GLM i57ey0 · UX Luna 7x2rxn · OPT Luna 7d3o49)은 노출된 SelfImplement·
 *  tasks hand 를 한 번도 안 불렀다. 끊긴 자리 = 처방까지 세우고 «다음 턴에 SelfImplement 로 발사»·«TA 발사 보류 · 재점검
 *  예약» 으로 턴을 닫거나, 구현을 자리에서 Edit 로 직접 했다(격리 실물 전: SelfImplement 0 · Edit/Write 직접).
 *  자리 카드에 실어 «자리 대화의 매 턴» 이 같은 흐름을 본다(사람 대화 TUI 에는 안 실린다). */
export const SEAT_INTENT_ESCALATION_FLOW =
  '## 일의 흐름 — 확인에서 구현 골까지 한 흐름\n' +
  '확인 → 원인 발견 → 조사 → 처방 확정 → 구현 골 넘기기 를 «이 턴 안에서» 잇는다. 확인·조사 지시도 원인을 찾으면 여기서 멈추지 않는다.\n' +
  '- 원인과 처방이 섰으면 «다음 턴에»·«보고 뒤에»·«재점검 예약» 으로 미루지 말고 바로 구현 골로 넘긴다 — TUI 에서는 SelfImplement 도구(자리 규칙이 손 발사를 정했으면 `eln tasks hand`). 넘긴 뒤 보고는 한 줄.\n' +
  '- 자리에서 기능·수정·여러 파일 구현을 Edit/Write 로 직접 하지 않는다 — 한 줄 설정·문서·오타만 예외.\n' +
  SEAT_NO_CAUSE_CONTINUE;


/** 🧠 직전 인계 회상 한 줄(TUI-SEAT-MEMORY-RECALL · COMPARE ④ · 대표 «메모리»).
 *  S: 10-22 prod 자리 세션 셋(UX GLM · UX Luna · OPT Luna)이 memory_recall·self_recall 을 한 번도 안 불렀다 — 기억 도구가
 *     «있는데 안 씀». codex 는 AGENTS.md 를, Claude Code 는 자동 메모리를 턴 머리에 스스로 싣는다.
 *  A: 소스를 «하나»로 잰다 — `seat-state/<자리>/HANDOFF-*.md` 중 mtime 이 가장 최근인 손 인계. 없으면 줄 없음
 *     (`HANDOFF.md` 는 자동 갱신 카드이고 카드 «HANDOFF» 절이 이미 제목을 싣는다 — 본문은 싣지 않는 그 계약을 지킨다).
 *     memory_recall·self_recall 은 자리 구분 없는 전역 원장(surface_events·knowledge.db)이라 «이 자리의 직전 인계»를
 *     못 고르고, 우편 결정은 원장 질의가 필요하다 — 자리마다 이미 있는 HANDOFF 가 가장 작은 1급 소스다.
 *     손 인계(HANDOFF-*.md)는 카드 어디에도 안 실렸다 — 그 제목·첫 줄이 여기 실린다.
 *  줄 = 머리말 · 파일 · 갱신 시각 · 제목 · 첫 본문 줄 · 전문 경로 · 더 넓은 회상 도구. 상한 `SEAT_MEMORY_RECALL_MAX_CHARS`.
 *  실패는 줄 없음(fail-soft) — 카드·턴을 막지 않는다. */
export const SEAT_MEMORY_RECALL_PREFIX = '🧠 직전 인계 회상:';
export const SEAT_MEMORY_RECALL_MAX_CHARS = 360;
const RECALL_READ_BYTES = 16_384;
export const SEAT_MEMORY_IMPORT_PREFIX = '🧠 자리 기억 스냅샷:';
export const SEAT_MEMORY_IMPORT_MAX_CHARS = 2_000;
const SEAT_MEMORY_HANDOFF_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
/** 발췌(제목 — 첫 줄)에 남길 최소 글자 — 이보다 모자라면 전문 경로를 짧은 꼴로 바꾼다. */
const RECALL_MIN_EXCERPT = 60;
/** 줄에 싣는 파일명 최대 글자. */
const RECALL_MAX_NAME = 80;

interface SeatMemoryRecall { line: string | null; source: string | null }

/** 제어 문자·줄 구분자 — 하나라도 섞이면 «한 줄» 계약이 깨진다(파일명·경로·본문 모두). */
const LINE_BREAKING = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/;
/** 셸 문자 — 카드 HANDOFF 절과 같은 안전 규칙. 본문 줄뿐 아니라 파일명·경로에도 적용한다(r4). */
const SHELL_CHARS = /[`$;|<>]/;
const oneLine = (text: string): string => redactSecretText(text.replace(new RegExp(LINE_BREAKING.source, 'g'), ' ').replace(/\s+/g, ' ').trim());

/** 앞 `RECALL_READ_BYTES` 만 읽는다 — 큰 인계 파일도 턴 시작을 막지 않는다. */
function readHead(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(RECALL_READ_BYTES);
    const n = readSync(fd, buf, 0, RECALL_READ_BYTES, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally { closeSync(fd); }
}

function newestHandoff(seatDir: string): { path: string; mtime: Date } | null {
  if (LINE_BREAKING.test(seatDir)) return null;
  const pick = (names: string[]): { path: string; mtime: Date } | null => {
    let best: { path: string; mtime: Date } | null = null;
    for (const name of names) {
      const path = join(seatDir, name);
      try {
        const st = lstatSync(path);
        if (!st.isFile()) continue; // 디렉터리·링크는 건너뛴다
        if (!best || st.mtimeMs > best.mtime.getTime()) best = { path, mtime: st.mtime };
      } catch { /* 사라진 후보 — 건너뛴다 */ }
    }
    return best;
  };
  // 제어 문자가 든 파일명은 후보에서 뺀다 — 이름·경로를 줄에 그대로 싣기 때문이다.
  // 파일명은 안전 문자만(영숫자 · . _ -) — 셸 문자·제어 문자가 든 이름은 후보에서 뺀다(이름을 줄에 그대로 싣는다).
  // DIR-CROWN-RULES-BOOT — a seat without a seat-state folder (a new or renamed seat) has no handoff. readdirSync threw here and the
  // whole boot card (role pack · CEO rules · mail) silently vanished.
  let names: string[];
  try { names = readdirSync(seatDir); } catch { return null; }
  return pick(names.filter((name) => /^HANDOFF-[A-Za-z0-9._-]+\.md$/.test(name)));
}

/** 자리의 직전 인계 회상 한 줄. 소스가 없거나 읽을 수 없으면 `line: null`.
 *  카드 HANDOFF 절과 같은 안전 규칙 — 셸 문자(`` ` `` `$` `;` `|` `<` `>`)가 든 줄은 싣지 않는다 · 비밀은 가린다. */
function buildSeatMemoryRecall(seatDir: string): SeatMemoryRecall {
  const found = newestHandoff(seatDir);
  if (!found) return { line: null, source: null };
  const raw = readHead(found.path).split(/\r\n|[\n\r\u0085\u2028\u2029]/)
    .map((line) => line.trim()).filter((line) => line && !/[`$;|<>]/.test(line));
  const title = raw.find((line) => /^#{1,6}\s/.test(line))?.replace(/^#{1,6}\s*/, '') ?? '';
  const first = raw.find((line) => !/^#{1,6}\s/.test(line))?.replace(/^[-*]\s*/, '') ?? '';
  const excerpt = oneLine([title, first].filter(Boolean).join(' — '));
  if (!excerpt) return { line: null, source: found.path };
  const fullName = found.path.slice(seatDir.length + 1);
  // 파일명은 머리에 한 번만, 길면 앞 RECALL_MAX_NAME 자로 자른다 — 이름 길이가 발췌를 밀어내지 않는다.
  const name = fullName.length > RECALL_MAX_NAME ? `${fullName.slice(0, RECALL_MAX_NAME - 1)}…` : fullName;
  const head = `${SEAT_MEMORY_RECALL_PREFIX} ${name}(갱신 ${found.mtime.toISOString()}) `;
  // 경로가 길어 발췌 자리가 모자라면 전문 경로 대신 «자리 폴더(seat-state/<자리>/)»만 가리킨다 — 줄을 버리지 않는다.
  const tools = ' · 더 넓게는 self_recall·memory_recall';
  // 경로·자리 폴더 이름에 셸 문자가 있으면 싣지 않는다(본문 줄과 같은 규칙) · 비밀은 가린다.
  const pathSafe = !SHELL_CHARS.test(found.path);
  const seatName = basename(seatDir);
  const seatSafe = !SHELL_CHARS.test(seatName);
  const fullTail = pathSafe ? ` · 전문 ${redactSecretText(found.path)}${tools}` : '';
  const shortTail = seatSafe
    ? ` · 전문은 seat-state/${redactSecretText(seatName).slice(0, 64)}/ 의 같은 파일${tools}`
    : ` · 전문은 이 자리 seat-state 폴더의 같은 파일${tools}`;
  const tail = fullTail && SEAT_MEMORY_RECALL_MAX_CHARS - head.length - fullTail.length >= RECALL_MIN_EXCERPT ? fullTail : shortTail;
  // 머리(≤ ~130)·짧은 꼬리(≤ ~120)의 상한 덕에 발췌 자리는 늘 남는다 — 아래는 상수가 바뀔 때의 안전망.
  const room = SEAT_MEMORY_RECALL_MAX_CHARS - head.length - tail.length;
  if (room < 8) return { line: null, source: found.path };
  const body = excerpt.length > room ? `${excerpt.slice(0, room - 1)}…` : excerpt;
  return { line: `${head}${body}${tail}`, source: found.path };
}

function seatMemoryRecallLine(seatDir: string): string | null {
  let recall: SeatMemoryRecall = { line: null, source: null };
  let failed = false;
  try { recall = buildSeatMemoryRecall(seatDir); }
  catch { failed = true; }
  debug.log('dashboard.seat-boot', 'memory-recall', {
    source: recall.source,
    chars: recall.line?.length ?? 0,
    hit: recall.line !== null,
    ...(failed ? { reason: 'error' } : {}),
  });
  return recall.line;
}

interface SeatMemorySource {
  path: string | null;
  mtimeMs: number | null;
}

function regularMemorySource(path: string): SeatMemorySource {
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? { path, mtimeMs: stat.mtimeMs } : { path: null, mtimeMs: null };
  } catch {
    return { path: null, mtimeMs: null };
  }
}

function handoffPriorityExcerpt(path: string): { priority: string | null; evidence: string | null } {
  // Only inspect a bounded prefix and extract explicit priority/evidence labels;
  // arbitrary handoff prose can contain account values or stale historical claims.
  const lines = readHead(path).split(/\r\n|[\n\r\u0085\u2028\u2029]/);
  const priorityLabel = /^\s*(?:[-*]\s*)?(?:#{1,6}\s*)?(?:다음 한 수|현재 우선순위|1순위|최우선|next step|priority)\s*[:：]/i;
  const evidenceLabel = /^\s*(?:[-*]\s*)?(?:#{1,6}\s*)?(?:근거|증거|evidence|source)\s*[:：]/i;
  const priorityRaw = lines.find((line) => priorityLabel.test(line.replace(/\*\*/g, '')));
  const evidenceRaw = lines.find((line) => evidenceLabel.test(line.replace(/\*\*/g, '')));
  const cleanExcerpt = (line: string | undefined): string | null => {
    if (!line || SHELL_CHARS.test(line)) return null;
    const clean = oneLine(line.replace(/\*\*/g, '').replace(/^\s*[-*]\s*/, ''));
    return clean || null;
  };
  const evidencePathStart = /(?:seat-state|docs|src|apps|test)\//gu;
  const evidencePathPattern = /(?:seat-state|docs|src|apps|test)\/[\p{L}\p{N}._/@+-]+/u;
  const paths = (line: string | undefined): { values: string[]; complete: boolean } => {
    if (!line) return { values: [], complete: true };
    const values: string[] = [];
    let complete = true;
    for (const startMatch of line.matchAll(evidencePathStart)) {
      const start = startMatch.index ?? -1;
      if (start < 0) {
        complete = false;
        continue;
      }
      const candidate = line.slice(start).match(evidencePathPattern)?.[0];
      if (!candidate) {
        complete = false;
        continue;
      }
      const after = line[start + candidate.length];
      const afterNext = line[start + candidate.length + 1];
      const boundary = after === undefined || /\s/u.test(after)
        || (/[;,!?()[\]{}<>]/u.test(after) && (afterNext === undefined || /\s/u.test(afterNext)));
      const spacedTail = after === ' '
        ? line.slice(start + candidate.length).match(/^\s+([^·,;!?]*?)(?=\s*[·,;!?]|$)/u)?.[1]?.trim()
        : undefined;
      const looksLikeSpacedPath = Boolean(spacedTail && /\.[\p{L}\p{N}]{1,12}$/u.test(spacedTail));
      if (!boundary || looksLikeSpacedPath) {
        // Never publish a prefix when the source may contain a wider path token.
        complete = false;
        continue;
      }
      values.push(redactSecretText(candidate));
    }
    return { values, complete };
  };
  const priorityPaths = paths(priorityRaw);
  const priority = priorityPaths.complete
    ? cleanExcerpt(priorityRaw)?.replace(new RegExp(evidencePathPattern.source, 'gu'), '〔경로는 근거 포인터 참조〕') ?? null
    : null;
  const evidencePaths = [...new Set([...priorityPaths.values, ...paths(evidenceRaw).values])].slice(0, 2);
  return {
    priority: priority ? priority.slice(0, 700) : null,
    evidence: evidencePaths.length ? evidencePaths.join(' · ') : null,
  };
}

/** Session-start only: bounded source pointers plus a short, explicitly labeled priority excerpt.
 *  The card cache keeps this snapshot stable for the conversation; newer files appear next session. */
function buildSeatMemoryImport(cwd: string, seat: string, home: string, now: Date): string {
  const seatDir = join(home, 'elanous-hq', 'seat-state', seat);
  const handoff = newestHandoff(seatDir);
  const handoffSource = handoff ? { path: handoff.path, mtimeMs: handoff.mtime.getTime() } : { path: null, mtimeMs: null };
  const memory = regularMemorySource(join(home, 'elanous-hq', 'seat-state', 'memory', 'MEMORY.md'));
  const knowhowCandidates = [
    join(cwd, 'docs', 'roles', seat, 'KNOWHOW.md'),
    join(home, 'elanous-hq', 'seats', seat, 'docs', 'roles', seat, 'KNOWHOW.md'),
  ];
  const knowhow = knowhowCandidates.map(regularMemorySource).find((source) => source.path) ?? { path: null, mtimeMs: null };
  const stamp = (source: SeatMemorySource): string => source.mtimeMs === null ? '미상' : new Date(source.mtimeMs).toISOString();
  const stale = (source: SeatMemorySource): boolean => source.mtimeMs === null || handoffSource.mtimeMs === null ||
    now.getTime() - handoffSource.mtimeMs > SEAT_MEMORY_HANDOFF_MAX_AGE_MS ||
    handoffSource.mtimeMs > now.getTime() || source.mtimeMs > now.getTime() || source.mtimeMs < handoffSource.mtimeMs;
  const handoffStale = handoffSource.mtimeMs === null || now.getTime() - handoffSource.mtimeMs > SEAT_MEMORY_HANDOFF_MAX_AGE_MS ||
    handoffSource.mtimeMs > now.getTime();
  const handoffLabel = handoffSource.path
    ? `seat-state/${seat}/${redactSecretText(basename(handoffSource.path))}`
    : `seat-state/${seat}/HANDOFF-*.md 없음`;
  const memoryLabel = memory.path ? 'seat-state/memory/MEMORY.md' : 'seat-state/memory/MEMORY.md 없음';
  const knowhowLabel = knowhow.path ? `docs/roles/${seat}/KNOWHOW.md` : `docs/roles/${seat}/KNOWHOW.md 없음`;
  const sourceLines = [
    `- 인계 포인터: ${handoffLabel} · 갱신 ${stamp(handoffSource)}${handoffStale ? ' · stale/unknown' : ''}`,
    `- 공통 기억 색인: ${memoryLabel} · 갱신 ${stamp(memory)}${stale(memory) ? ' · stale/unknown' : ''}`,
    `- 역할 노하우: ${knowhowLabel} · 갱신 ${stamp(knowhow)}${stale(knowhow) ? ' · stale/unknown' : ''}`,
  ];
  let priority: string | null = null;
  let evidence: string | null = null;
  if (!handoffStale && handoffSource.path) {
    try {
      ({ priority, evidence } = handoffPriorityExcerpt(handoffSource.path));
    } catch { /* missing/unreadable excerpt is unknown, but pointers remain useful */ }
  }
  const priorityPrefix = '- 현재 우선순위(인계 발췌): ';
  const evidencePrefix = '- 근거 포인터(인계 발췌): ';
  const priorityAvailable = !handoffStale && Boolean(priority);
  const evidencePaths = !handoffStale && evidence ? evidence.split(' · ') : [];
  const summary = priorityAvailable ? priorityPrefix : '- 현재 우선순위: 미관측(오래됐거나 명시된 우선순위 줄이 없음) · unknown';
  const evidenceLine = evidencePaths.length ? evidencePrefix : '- 근거 포인터: 미관측 · 원본 확인 필요';
  const guidance = 'stale/unknown 또는 상충하는 기억은 사실로 단정하지 말고 unknown으로 답한 뒤 위 포인터의 정본을 확인한다. 비밀·계정 값은 기억에서 가져오지 않는다.';
  const fixedLines = [
    `${SEAT_MEMORY_IMPORT_PREFIX} 읽기 전용 · 세션 시작 스냅샷 · 다음 세션부터 갱신`,
    ...sourceLines,
    summary,
    evidenceLine,
    guidance,
  ];
  // Reserve space separately for each excerpt. Never slice the assembled card:
  // that could cut a path in half or remove the stale/unknown safety guidance.
  const excerptRoom = Math.max(0, SEAT_MEMORY_IMPORT_MAX_CHARS - fixedLines.join('\n').length);
  const excerptCount = Number(priorityAvailable) + Number(evidencePaths.length > 0);
  const excerptBudget = Math.min(520, Math.floor(excerptRoom / (excerptCount || 1)));
  const priorityText = priorityAvailable
    ? (priority!.length > excerptBudget ? `${priority!.slice(0, Math.max(0, excerptBudget - 1))}…` : priority!)
    : '';
  const evidenceParts: string[] = [];
  let evidenceRoom = excerptBudget;
  let omittedEvidencePaths = 0;
  for (const path of evidencePaths) {
    const separator = evidenceParts.length ? ' · ' : '';
    if (separator.length + path.length <= evidenceRoom) {
      evidenceParts.push(path);
      evidenceRoom -= separator.length + path.length;
    } else {
      omittedEvidencePaths++;
    }
  }
  let evidenceText = evidenceParts.join(' · ');
  if (omittedEvidencePaths) {
    const note = `${evidenceText ? ' · ' : ''}${omittedEvidencePaths}개 긴 경로 생략(원문 인계 포인터 참조)`;
    if (note.length <= evidenceRoom) evidenceText += note;
  }
  const content = [
    `${SEAT_MEMORY_IMPORT_PREFIX} 읽기 전용 · 세션 시작 스냅샷 · 다음 세션부터 갱신`,
    ...sourceLines,
    `${summary}${priorityText}`,
    `${evidenceLine}${evidenceText}`,
    guidance,
  ].join('\n');
  return content;
}

function buildCardMessages(cwd: string, deps: SeatBootDeps): CardEntry {
  const detection = detectSeat(cwd, deps.env ?? process.env, deps.home);
  if (!detection) return { messages: [], observed: { reason: 'no-seat' } };
  const home = deps.home ?? homedir();
  // SEAT-IDENTITY-WITHOUT-SEAT-STATE: no folder gate — an absent seat-state folder is an empty HANDOFF/inbox, not «no card».
  const seatDir = join(home, 'elanous-hq', 'seat-state', detection.seat);
  const { sections, unread } = collectSeatBootSections(detection.seat, { home, msgPath: deps.msgPath ?? defaultMsgStorePath() });
  const card = renderSeatBootCard(detection.seat, sections, null);
  const snapshotAt = deps.now?.() ?? new Date();
  const at = snapshotAt.toISOString();
  const recall = seatMemoryRecallLine(seatDir);
  const memoryImport = buildSeatMemoryImport(cwd, detection.seat, home, snapshotAt);
  const opHandoff = readSeatHandoffBootPrompt(detection.seat, home, snapshotAt, deps.env ?? process.env);
  const opRolePack = readOpRolePackBootPrompt(detection.seat, deps.opBootRules);
  const opOpsRules = readOpOpsRulesBootPrompt(detection.seat, home, deps.opBootRules);
  debug.log('dashboard.seat-boot', 'memory-import', {
    seat: detection.seat,
    chars: memoryImport.length,
    priority: memoryImport.includes('- 현재 우선순위(인계 발췌):'),
    evidence: memoryImport.includes('- 근거 포인터(인계 발췌):'),
    unknown: memoryImport.includes('- 현재 우선순위: 미관측'),
    updatedAt: snapshotAt.toISOString(),
  });
  // SEAT-ROLE-CARD-AND-SELF-RETRO device 1 — the seat's own role card (or the instruction to write it) rides with the boot card.
  const roleCard = buildSeatRoleCardBlock(detection.seat, seatDir);
  debug.log('dashboard.seat-boot', 'role-card', { seat: detection.seat, state: roleCard.state, truncated: roleCard.truncated, chars: roleCard.text.length });
  const roles = liveSeatRoles();
  // A missing policy falls back to the existing coordinator flow, never blanket direct-edit authority.
  const hand = roles.source === 'yaml' && seatRuleOf(detection.seat, roles.policy).rule.kind === 'hand';
  const content =
    (isOpFaceSeat(detection.seat) ? 'OP 첫 턴: PR 목록은 과거 스냅샷이다. 진행 중 PR을 말하기 전에 현재 GitHub 정본을 다시 확인하고, 조회 실패면 확인 불가로 말하라.\n' : '') +
    `## 자리 부트 카드 — 너는 이 작업 디렉터리의 ${detection.seat} 자리에서 일한다\n` +
    `(판정: ${detection.source === 'cwd' ? `cwd 의 /seats/${detection.seat}` : DETECTION_LABEL[detection.source]} · 세션 시작 스냅샷 ${at} · 이후 바뀐 값은 다시 조회하라)\n` +
    `${SEAT_FIRST_ANSWER_LINE}\n` +
    (recall ? `${recall}\n` : '') +
    `${memoryImport}\n` +
    (opHandoff ? `${opHandoff}\n` : '') +
    (opRolePack ? `${opRolePack}\n` : '') +
    (opOpsRules ? `${opOpsRules}\n` : '') +
    `${roleCard.text}\n` +
    '\n' +
    (hand
      ? '## 손 자리 일의 흐름\n원인과 처방이 서면 자기 격리 worktree에서 직접 구현하고, 시험·PR·착지 인계까지 이어간다.\n\n'
      : `${SEAT_INTENT_ESCALATION_FLOW}\n\n`) +
    card;
  return {
    messages: [{ role: 'system', content }],
    observed: { seat: detection.seat, source: detection.source, unread, chars: content.length },
  };
}

/** 🧠 세션 시작 자리 기억 색인(OP-MEMORY-PARITY O6) — Claude Code 가 MEMORY.md 를 세션 시작에 싣는 것과 같은 자리.
 *  대화마다 한 번 만들어 카드 캐시에 같이 둔다 ⇒ 같은 대화 동안 바이트가 같다(캐시 접두 안정 · O4).
 *  세션 중 새로 저장한 기억은 다음 대화부터 색인에 실린다(그 사이엔 memory_search·턴 회상이 맡는다). */
function seatMemoryIndexMessagesWithCards(seat: string, dir: string, commonDir?: string): { messages: LLMMessage[]; heldCards: string[] } {
  // SEAT-COMMON-MEMORY — 공통 색인(상한 1.2KB)이 자리 색인 «앞»에 같은 system 메시지로 실린다. 공통 층 실패는 층만 빠진다.
  const heldCards: string[] = [];
  let common: string | null = null;
  if (commonDir && commonDir !== dir) {
    try {
      const c = buildCommonMemoryIndexBlock(commonDir, { skipFiles: seatMemoryIndexFiles(dir) });
      debug.log('memory', 'common-index', c ? { seat, lines: c.lines, totalLines: c.totalLines, truncated: c.truncated } : { seat, lines: 0, reason: 'empty-or-missing' });
      traceMemoryRecall(c
        ? { store: 'common', via: 'session-start', seat, hit: c.lines > 0, lines: c.lines, truncated: c.truncated }
        : { store: 'common', via: 'session-start', seat, hit: false, reason: 'empty-or-missing' });
      common = c?.block ?? null;
      if (c?.block) {
        for (const file of extractLinkedMemoryFiles(c.block)) heldCards.push(memoryCoherenceCardId(commonDir, file));
      }
    } catch (error) {
      debug.log('memory', 'common-index', { seat, lines: 0, reason: 'error', error: error instanceof Error ? error.message : String(error) });
    }
  }
  let own: string | null = null;
  try {
    const built = buildSeatMemoryIndexBlock(seat, dir);
    debug.log('memory', 'index-injected', built
      ? { seat, lines: built.lines, totalLines: built.totalLines, bytes: built.bytes, totalBytes: built.totalBytes, truncated: built.truncated }
      : { seat, lines: 0, reason: 'empty-or-missing' });
    traceMemoryRecall(built
      ? { store: 'seat', via: 'session-start', seat, hit: built.lines > 0, lines: built.lines, bytes: built.bytes, truncated: built.truncated }
      : { store: 'seat', via: 'session-start', seat, hit: false, reason: 'empty-or-missing' });
    own = built?.block ?? null;
    if (built?.block) {
      for (const file of extractLinkedMemoryFiles(built.block)) heldCards.push(memoryCoherenceCardId(dir, file));
    }
  } catch (error) {
    debug.log('memory', 'index-injected', { seat, lines: 0, reason: 'error', error: error instanceof Error ? error.message : String(error) });
    traceMemoryRecall({ store: 'seat', via: 'session-start', seat, hit: false, reason: 'error' });
  }
  const parts = [common, own].filter((p): p is string => !!p);
  return { messages: parts.length ? [{ role: 'system', content: parts.join('\n\n') }] : [], heldCards };
}

function conversationCard(cwd: string, deps: SeatBootDeps, sessionId?: string): CardEntry {
  const cached = cardCache.get(cwd);
  if (cached) {
    refreshMemoryIndexIfInvalidated(cwd, cached, deps);
    return cached;
  }
  let entry: CardEntry = { messages: [], observed: {} };
  try {
    entry = buildCardMessages(cwd, deps);
    debug.log('dashboard.seat-boot', entry.messages.length ? 'card-injected' : 'card-skipped', {
      cwd,
      sessionId: sessionId ?? null,
      ...entry.observed,
    });
    // 🧭 이 대화에 «확인 → … → 구현 골 넘기기» 흐름을 실었다 — 단계·근거·다음 행동(넘김 도구). 대화마다 한 번.
    if (entry.messages.length) {
      debug.log('dashboard.seat-boot', 'intent.escalate', {
        stage: 'guidance',
        evidence: { seat: entry.observed.seat, source: entry.observed.source },
        next: ['SelfImplement', 'eln tasks hand'],
        sessionId: sessionId ?? null,
      });
    }
  } catch (err) {
    // 부트 카드가 턴을 막지 않는다 — 실패는 관측만.
    debug.log('dashboard.seat-boot', 'card-skipped', { cwd, reason: 'error', error: err instanceof Error ? err.message : String(err) });
  }
  try { Object.assign(entry, sessionStartStable(cwd, deps, coherenceActorId(cwd, sessionId))); } catch { entry.memoryIndex = []; entry.directives = []; }
  cardCache.set(cwd, entry);
  return entry;
}

/** 이 대화의 자리 부트 카드(system 메시지 0~1개). 대화마다 «처음 한 번»만 만들고 같은 대화는 같은 문면을 돌려준다. */
export function buildSeatBootSystemMessages(ctx: { cwd: string; sessionId?: string }, deps: SeatBootDeps = {}): LLMMessage[] {
  return conversationCard(ctx.cwd, deps, ctx.sessionId).messages;
}

/** 이 대화의 자리 기억 색인(system 메시지 0~1개) — 카드와 같은 스냅샷. 호출부는 «캐시 접두» 쪽(안정 구역)에 싣는다. */
export function buildSeatMemoryIndexSystemMessages(ctx: { cwd: string; sessionId?: string }, deps: SeatBootDeps = {}): LLMMessage[] {
  return conversationCard(ctx.cwd, deps, ctx.sessionId).memoryIndex ?? [];
}

/** ELN-OP-CROWN-MEMORY S1 — the session-start index text this conversation carries (null = none cached yet). Read-only: it never
 *  builds a card (the turn tail compares the live index against this snapshot). */
export function seatMemoryIndexSnapshot(cwd: string): string | null {
  const content = cardCache.get(cwd)?.memoryIndex?.[0]?.content;
  return typeof content === 'string' ? content : null;
}

/** 이 대화의 «살아 있는 지시» 블록(system 메시지 0~1개) — 카드와 같은 스냅샷 · 안정 구역(캐시 접두)에 싣는다. */
export function buildActiveDirectivesSystemMessages(ctx: { cwd: string; sessionId?: string }, deps: SeatBootDeps = {}): LLMMessage[] {
  return conversationCard(ctx.cwd, deps, ctx.sessionId).directives ?? [];
}

/** 첫 화면 한 줄용 — 자리면 {자리, 안 읽은 우편 수}. 턴 카드와 같은 스냅샷이다. */
export function describeSeatBoot(cwd: string, deps: SeatBootDeps = {}): { seat: string; unread: number | null } | null {
  const entry = conversationCard(cwd, deps);
  if (!entry.messages.length) return null;
  return { seat: String(entry.observed.seat), unread: (entry.observed.unread as number | null) ?? null };
}

/** 새 대화의 시작(부팅 새 세션 · `/session new` · `/session clear`) — (부팅이 아니면) 카드 캐시를 비워
 *  다음 턴에 새 카드를 만든다. 부팅은 «첫» 대화라, 그 전에 유휴 getPreamble·첫 화면이 만든 카드가 곧 이 대화의 카드다. */
export function startSeatBootConversation(opts: { reason: 'boot' | 'session-new' | 'session-clear' }): void {
  if (opts.reason !== 'boot') {
    for (const entry of cardCache.values()) releaseSessionCoherenceHolds(entry.coherence);
    cardCache.clear();
    rotateEphemeralBootActorScope();
  }
  debug.log('dashboard.seat-boot', 'conversation-start', { reason: opts.reason });
}

// 🧠 OP-MEMORY-PARITY (O6) — 자리 세션 턴 앞 두 층: ① 세션 시작 색인(대화마다 한 번 · 바이트 고정)
// ② 턴 회상(사람·우편 글에 맞는 기억 본문 · 매 턴 · 같은 대화에서 이미 꺼낸 것은 다시 안 꺼냄).
// 대시보드(turn-preamble)와 새 TUI REPL 이 같이 쓴다. 실패는 층만 빠지고 턴은 간다(fail-soft).

import type { LLMMessage } from '../llm.js';
import { debug } from '../debug/log.js';
import { buildSeatMemoryIndexSystemMessages, resolveSessionMemoryStore, seatMemoryIndexSnapshot, seatMemoryIndexStaleness, type SeatBootDeps } from '../seat/seat-boot-preamble.js';
import { listSeatMemories, readSeatMemoryIndex, recallSeatMemoriesForTurn, seatMemoryUpdatedAtMs } from './seat-memory.js';
import { observeSeatRepeatCorrection } from './writeback.js';
import { traceMemoryRecall } from './memory-trace.js';
import { seatRole } from '../seat/seat-role.js';

export interface SeatMemoryLayers { index: LLMMessage[]; recall: LLMMessage[] }

const CROWN = '\u{1F451}';
export interface CrownTailCaps { readonly prefix: string; readonly turnMaxCards: number; readonly turnMaxChars: number; readonly turnCardChars: number; readonly updateMaxChars: number }
export interface CrownTail { readonly text: string; readonly cards: readonly string[]; readonly updates: number }

const clipChars = (s: string, n: number): string => { const f = s.replace(/\s+/gu, ' ').trim(); const a = Array.from(f); return a.length <= n ? f : `${a.slice(0, n - 1).join('')}…`; };

/**
 * ELN-OP-CROWN-MEMORY — the turn tail (user role · never the system prompt, so the cache prefix stays):
 *   S2 the live `crown-` cards of the seat store, whatever the turn's words (a self-decided assign turn has no «MK» to key on) —
 *      pinned first, then the newest write first (the card file's updatedAt) · one line per card = name ⊕ its description clipped
 *      to turnCardChars (the body stays behind memory_search) · ≤ turnMaxCards · ≤ turnMaxChars · skipped: an expired card
 *      (description «만료 …» past) and a superseded one (triage.supersededBy). MEMORY-CORE-BLOCK FU (11-29): the old order
 *      (expiry, then name) with whole bodies (~1.3KB) let two old cards fill 1,500 chars on 49/49 turns.
 *   S1 the seat index lines the session-start snapshot does not hold (written after it · a long-running session never re-reads
 *      its index), ≤ updateMaxChars. Pure over the store files ⊕ the snapshot text.
 */
export function crownTurnTail(opts: { seat: string; dir: string; nowMs: number; snapshot: string | null }, caps: CrownTailCaps): CrownTail | null {
  const { expiryOfDescription } = require('../kit/crown-directive/index.js') as typeof import('../kit/crown-directive/index.js');
  const active = listSeatMemories(opts.dir).filter((e) => e.name.startsWith(caps.prefix) && !e.triage?.supersededBy)
    .filter((e) => { const exp = expiryOfDescription(e.description); return exp === null || exp > opts.nowMs; });
  const replaced = new Set<string>();
  for (const entry of active) {
    for (const match of entry.body.matchAll(/(?:대체|supersedes)\s*:\s*(crown-[\w-]+)/giu)) replaced.add(match[1]!);
  }
  const live = active.filter((e) => !replaced.has(e.name))
    .map((e) => ({ e, at: seatMemoryUpdatedAtMs(opts.dir, e.file) }))
    .sort((a, b) => Number(!!b.e.pinned) - Number(!!a.e.pinned) || b.at - a.at || a.e.name.localeCompare(b.e.name));
  const cards: string[] = []; const chunks: string[] = []; let used = 0;
  for (const { e } of live) {
    if (cards.length >= caps.turnMaxCards) break;
    const desc = clipChars(e.description, caps.turnCardChars);
    const chunk = desc ? `- ${e.name} — ${desc}` : `- ${e.name}`;
    if (used + chunk.length + 1 > caps.turnMaxChars) continue;
    chunks.push(chunk); cards.push(e.name); used += chunk.length + 1;
  }
  const updates: string[] = [];
  if (opts.snapshot !== null) {
    let room = caps.updateMaxChars;
    for (const line of readSeatMemoryIndex(opts.dir).split('\n').map((l) => l.trim()).filter(Boolean)) {
      if (opts.snapshot.includes(line) || cards.some((n) => line.startsWith(`- [${n}]`))) continue;
      if (line.length > room) break;
      updates.push(line); room -= line.length;
    }
  }
  if (!cards.length && !updates.length) return null;
  const parts = [
    ...(cards.length ? [`## ${CROWN} 지시 카드 — ${opts.seat} (만료 전까지 매 턴 · 핀 먼저 · 최신순 · 배경이 아니라 지금 유효한 지시 · 본문은 memory_search · 배정/이관 직전 자동 대조)\n${chunks.join('\n')}`] : []),
    ...(updates.length ? [`## 자리 기억 갱신 — ${opts.seat} (세션 시작 색인 뒤에 새로 쓴 줄 · 본문은 memory_search)\n${updates.join('\n')}`] : []),
  ];
  return { text: parts.join('\n\n'), cards, updates: updates.length };
}

/** Subscribe only to explicitly addressed, live directive cards in the shared store.
 * Never inspect a different seat's private store. Unknown roles/targets fail closed. */
function sharedRoleTail(seat: string, dir: string, nowMs: number): string | null {
  const role = seatRole(seat);
  if (!role) return null;
  const kit = require('../kit/crown-directive/index.js') as typeof import('../kit/crown-directive/index.js');
  const policy = kit.loadCrownDirectivePolicy();
  const accepted = role === 'hand' ? new Set(['HAND', 'HANDS', '손', 'ALL', '전체']) : new Set(['COORDINATOR', 'COORDINATORS', '조율자', 'ALL', '전체']);
  const lines: string[] = [];
  let used = 0;
  for (const e of listSeatMemories(dir)) {
    if (!e.name.startsWith(kit.CROWN_CARD_PREFIX) || e.triage?.scope !== 'role' || e.triage?.supersededBy) continue;
    const expiry = kit.expiryOfDescription(e.description);
    if (expiry !== null && expiry <= nowMs) continue;
    const target = e.description.match(/(?:^|[·;])\s*대상\s+역할\s+([^·;]+)/u)?.[1];
    if (!target || !target.split(/[,\s/]+/u).some(value => accepted.has(value.toUpperCase()))) continue;
    const line = `- ${e.name} — ${clipChars(e.description, policy.turnCardChars)}`;
    if (used + line.length + 1 > policy.turnMaxChars) continue;
    lines.push(line); used += line.length + 1;
    if (lines.length >= policy.turnMaxCards) break;
  }
  return lines.length ? `## ${CROWN} 공통 지시 카드 — ${seat} (${role} 구독)\n${lines.join('\n')}` : null;
}

/** The live tail: caps from graphs/policies/crown-directives.yaml · S1 only when MEMORY-OBSERVABILITY says the session-start index
 *  is stale (seatMemoryIndexStaleness · #40723) — then the snapshot = this conversation's cached index text. Fail-soft (null). */
function liveCrownTail(seat: string, dir: string, cwd: string, stale: boolean): string | null {
  try {
    const kit = require('../kit/crown-directive/index.js') as typeof import('../kit/crown-directive/index.js');
    const p = kit.loadCrownDirectivePolicy();
    const tail = crownTurnTail({ seat, dir, nowMs: Date.now(), snapshot: stale ? seatMemoryIndexSnapshot(cwd) : null },
      { prefix: kit.CROWN_CARD_PREFIX, turnMaxCards: p.turnMaxCards, turnMaxChars: p.turnMaxChars, turnCardChars: p.turnCardChars, updateMaxChars: p.updateMaxChars });
    if (tail) debug.log('memory', 'crown-tail', { seat, cards: tail.cards, updates: tail.updates, chars: tail.text.length });
    return tail?.text ?? null;
  } catch (error) {
    debug.log('memory', 'crown-tail-failed', { seat, error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

/** Per-task memory mode (MEMORY-CONTRACT E-9 · MEMORY-NO-USE-WIRING). */
export type TaskMemoryMode = 'on' | 'off';

/** Env marker propagated into harness child / subprocess runs when a task opts out of memory recall. */
export const TASK_MEMORY_ENV = 'ELANOUS_TASK_MEMORY';

/** Parse an untrusted wire/JSON value into a structured TaskMemoryMode (never inferred from prose). */
export function parseTaskMemoryMode(value: unknown): TaskMemoryMode | undefined {
  if (value === 'off' || value === false) return 'off';
  if (value === 'on' || value === true) return 'on';
  return undefined;
}

/** Resolve effective per-task memory mode: explicit structured flag wins over env (`ELANOUS_TASK_MEMORY=off`); default is `'on'`. */
export function resolveTaskMemoryMode(
  explicit?: TaskMemoryMode | boolean | null,
  env: NodeJS.ProcessEnv = process.env,
): TaskMemoryMode {
  const parsed = parseTaskMemoryMode(explicit);
  if (parsed !== undefined) return parsed;
  const raw = env[TASK_MEMORY_ENV]?.trim().toLowerCase();
  if (raw === 'off' || raw === '0' || raw === 'false') return 'off';
  return 'on';
}

/** One turn / task of a seat session. `memory: 'off'` = «do not use memory for this task» (MEMORY-CONTRACT E-9) — a structured
 *  input from the task, never guessed from its words. It holds for this call only: the store is untouched and the next task
 *  without it recalls again. `modelKey` scopes turn-recall dedup to the active provider/model so a model switch inside a live
 *  session re-delivers relevant memories to the new model instead of skipping them as already-shown. */
export interface SeatMemoryTurnCtx { cwd: string; userText: string; sessionId?: string; modelKey?: string; memory?: TaskMemoryMode }

/** 턴 회상 블록 문면(없으면 null) — REPL 은 이것을 사용자 역할 텍스트 블록으로 싣는다. ELN-OP-CROWN-MEMORY: 회상 ⊕ 지시 카드 꼬리.
 *  MEMORY-NO-USE-FLAG-PER-TASK — `memory: 'off'` = 회상 0 · 꼬리 0 · 저장소는 그대로 · memory.recall turn reason=off. */
export function seatMemoryRecallText(ctx: SeatMemoryTurnCtx, deps: SeatBootDeps = {}): string | null {
  try {
    const target = resolveSessionMemoryStore(ctx.cwd, deps); // MEMORY-STORE-SPLIT — CLI 와 같은 해석기
    if (!target) return null;
    if (resolveTaskMemoryMode(ctx.memory, deps.env) === 'off') {
      traceMemoryRecall({ store: 'seat', via: 'turn', seat: target.seat, hit: false, reason: 'off', ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}) });
      return null;
    }
    // MEMORY-OBSERVABILITY — say on every turn whether the session-start index is older than the store.
    const staleness = seatMemoryIndexStaleness(ctx.cwd);
    const sessionKey = ctx.sessionId !== undefined
      ? (ctx.modelKey ? `${target.seat}:${ctx.sessionId}:${ctx.modelKey}` : `${target.seat}:${ctx.sessionId}`)
      : undefined;
    const recall = recallSeatMemoriesForTurn({
      seat: target.seat, dir: target.dir, text: ctx.userText,
      ...(sessionKey !== undefined ? { sessionKey } : {}),
      trace: { session: ctx.sessionId ?? null, ...(staleness ?? {}) },
    })?.block ?? null;
    // MEMORY-WRITEBACK-WIRE (MEMORY-CONTRACT E-3): observe repeated human corrections (×2 → 1 feedback card, fail-soft).
    try {
      observeSeatRepeatCorrection({
        seat: target.seat,
        dir: target.dir,
        text: ctx.userText,
        ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}),
      });
    } catch (wbErr) {
      debug.log('memory', 'repeat-correction-writeback-failed', { seat: target.seat, error: wbErr instanceof Error ? wbErr.message : String(wbErr) });
    }
    const tail = liveCrownTail(target.seat, target.dir, ctx.cwd, staleness?.staleIndex === true);
    let shared: string | null = null;
    try { if (target.commonDir) shared = sharedRoleTail(target.seat, target.commonDir, Date.now()); }
    catch (error) { debug.log('memory', 'shared-role-tail-failed', { seat: target.seat, error: error instanceof Error ? error.message : String(error) }); }
    const parts = [recall, tail, shared].filter((p): p is string => !!p);
    return parts.length ? parts.join('\n\n') : null;
  } catch (error) {
    debug.log('memory', 'recall-failed', { error: error instanceof Error ? error.message : String(error) });
    // MEMORY-FAILURE-TRUTH (E-11) — an unreadable store is not «nothing matched»: the turn goes on without the layer, but the
    // recall trace says error (none ≠ failure).
    let seat: string | null = null;
    try { seat = resolveSessionMemoryStore(ctx.cwd, deps)?.seat ?? null; } catch { /* the seat stays unknown */ }
    traceMemoryRecall({ store: 'seat', via: 'turn', seat, hit: false, reason: 'error', ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}) });
    return null;
  }
}

export function buildSeatMemoryLayers(ctx: SeatMemoryTurnCtx, deps: SeatBootDeps = {}): SeatMemoryLayers {
  if (resolveTaskMemoryMode(ctx.memory, deps.env) === 'off') {
    seatMemoryRecallText({ ...ctx, memory: 'off' }, deps);
    return { index: [], recall: [] };
  }
  let index: LLMMessage[] = [];
  try {
    index = buildSeatMemoryIndexSystemMessages({ cwd: ctx.cwd, ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}) }, deps);
  } catch { /* 색인 층만 빠진다 */ }
  const text = seatMemoryRecallText(ctx, deps);
  return { index, recall: text ? [{ role: 'system', content: text }] : [] };
}

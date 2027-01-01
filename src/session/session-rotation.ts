// ── CONTEXT-BUDGET-ROTATION (0.3.34) ⊕ SESSION-ROTATE-ON-COMPACT-FAIL (CEO 11-29) — session rotation ──
//
// A session whose compaction has nothing left to fold keeps dragging the same record. Rotation = at a turn boundary,
// the live record moves to an ARCHIVE session and the live session restarts from one handoff row.
//
// 11-29 OP audit: one OP session ran 3 days (33,012 rows · 1.29M tokens); rotation failed 54/54 in 24 h with
// «compact summarise timed out», so every turn dropped ~1,780 rows unsummarized and 18 % of turns were refused at the
// 400K request cap. Two faults, both fixed here:
//   ① rotation depended on the summary — a timeout or failure left the session as it was. Now the handoff is always
//      written: the summary when it arrives in time, otherwise a deterministic handoff (WORLD block · open commitments
//      · decision ids · PRs · recent human turns verbatim). The rotation never waits on the summary's success.
//   ② a successful rotation created a NEW session id that no caller adopted (TUI · repl · resume · steer buckets all
//      keep the id they hold), so the new session was an orphan and the old one kept growing. Now the live id stays and
//      its record is replaced; the old record is kept whole in the archive session (`eln session show <archiveId>`).
// Policy numbers: graphs/policies/session-rotation.yaml.
//
// Contracts kept: masking happens at the model-input boundary (redactSecretText) — the archive holds the original rows
// byte for byte; rows appended while the summary ran stay in the live record (no mail lost); a turn in flight never
// rotates; an unanswered human turn never rotates.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  createSession, loadSession, rewriteSessionMessages, sessionRoot, updateSessionMeta,
  withSessionLock, SessionLockTimeoutError,
  type SerializedMessage, type SessionMeta,
} from './index.js';
import { estimateTokens } from '../tokens.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { getCompactSystemPrompt, compactConversation } from '../compact/summarize.js';
import { resolveSummarizerModel } from '../compact/provider.js';
import type { LLMMessage } from '../llm.js';
import { debug } from '../debug/log.js';
import {
  CONTEXT_HANDOFF_MAX_TOKENS,
  CONTEXT_ROTATION_NO_OP_STREAK,
  CONTEXT_ROTATION_TURN_CAP,
  measureRecordTokens,
  shouldRotate,
} from './context-budget.js';

// ── policy (graphs/policies/session-rotation.yaml) ──────────────────────────────────────────────────────────────

export interface RotationPolicy {
  recordTokens: number;
  noOpStreak: number;
  humanTurnCap: number;
  cooldownMs: number;
  summaryTimeoutMs: number;
  handoffMaxChars: number;
  recentHumanTurns: number;
  humanTurnChars: number;
  replyChars: number;
  worldChars: number;
  prMax: number;
  decisionMax: number;
  commitmentWindowMs: number;
  commitmentMax: number;
}

export const DEFAULT_ROTATION_POLICY: RotationPolicy = {
  recordTokens: 240_000,
  noOpStreak: CONTEXT_ROTATION_NO_OP_STREAK,
  humanTurnCap: CONTEXT_ROTATION_TURN_CAP,
  cooldownMs: 30 * 60_000,
  summaryTimeoutMs: 120_000,
  handoffMaxChars: 60_000,
  recentHumanTurns: 13,
  humanTurnChars: 4_000,
  replyChars: 800,
  worldChars: 8_000,
  prMax: 20,
  decisionMax: 30,
  commitmentWindowMs: 72 * 3_600_000,
  commitmentMax: 15,
};

export const rotationPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'session-rotation.yaml');

function num(v: unknown, fallback: number, min: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min ? v : fallback;
}

export function parseRotationPolicy(text: string): RotationPolicy {
  const { parse } = require('yaml') as typeof import('yaml');
  const raw = (parse(text) ?? {}) as Record<string, Record<string, unknown> | unknown>;
  const sec = (k: string): Record<string, unknown> => {
    const v = raw[k];
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  };
  const d = DEFAULT_ROTATION_POLICY;
  const trigger = sec('trigger'); const summary = sec('summary'); const handoff = sec('handoff');
  return {
    recordTokens: num(trigger.record_tokens, d.recordTokens, 1_000),
    noOpStreak: num(trigger.no_op_streak, d.noOpStreak, 1),
    humanTurnCap: num(trigger.human_turn_cap, d.humanTurnCap, 1),
    cooldownMs: num(raw.cooldown_min, d.cooldownMs / 60_000, 0) * 60_000,
    summaryTimeoutMs: num(summary.timeout_ms, d.summaryTimeoutMs, 1),
    handoffMaxChars: num(handoff.max_chars, d.handoffMaxChars, 2_000),
    recentHumanTurns: num(handoff.recent_human_turns, d.recentHumanTurns, 0),
    humanTurnChars: num(handoff.human_turn_chars, d.humanTurnChars, 100),
    replyChars: num(handoff.reply_chars, d.replyChars, 0),
    worldChars: num(handoff.world_chars, d.worldChars, 0),
    prMax: num(handoff.pr_max, d.prMax, 0),
    decisionMax: num(handoff.decision_max, d.decisionMax, 0),
    commitmentWindowMs: num(handoff.commitment_window_hours, d.commitmentWindowMs / 3_600_000, 0) * 3_600_000,
    commitmentMax: num(handoff.commitment_max, d.commitmentMax, 0),
  };
}

export function loadRotationPolicy(path = rotationPolicyPath()): RotationPolicy {
  try { return parseRotationPolicy(readFileSync(path, 'utf8')); } catch { return DEFAULT_ROTATION_POLICY; }
}

// ── in-process state ────────────────────────────────────────────────────────────────────────────────────────────

const noOpStreaks = new Map<string, number>();
/** A rotation that failed outright (store error) backs off for the cooldown — never a retry every turn. */
const failedAt = new Map<string, number>();

/** no-op compaction 1회 기록 — 연속 카운터 증가. */
export function recordNoOpRotation(sessionId: string): void {
  noOpStreaks.set(sessionId, (noOpStreaks.get(sessionId) ?? 0) + 1);
}

/** 교대 성사 후 카운터 초기화. */
export function clearRotationStreak(sessionId: string): void {
  noOpStreaks.delete(sessionId);
}

export function getNoOpRotationStreak(sessionId: string): number {
  return noOpStreaks.get(sessionId) ?? 0;
}

/** 시험용 상태 초기화. */
export function resetRotationStateForTest(): void {
  noOpStreaks.clear();
  failedAt.clear();
  testSeam = {};
}

// ── rows ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** 감사행(tool · goalInterim) 제외 — compact-session isAuditRow 와 동일 기준. */
function isAuditRow(m: SerializedMessage): boolean {
  return m.role === 'tool' || m.goalInterim === true;
}

function isHumanRow(m: SerializedMessage): boolean {
  return m.role === 'user' && (!m.from || m.from.kind === 'human');
}

/** §4-4② — 기계 우편 행은 [seat-mail …] 한 줄 스텁으로(compact-session stubMailRow 와 동형). */
function stubMailRow(m: SerializedMessage): SerializedMessage {
  const from = m.from;
  if (!from || from.kind === 'human') return m;
  const firstLine = m.content.split('\n', 1)[0] ?? '';
  const stub = `[seat-mail ${from.msgId ?? '(unnumbered)'} from ${from.seat ?? from.kind}] ${firstLine}`;
  return { ...m, content: stub };
}

/** 행 → LLM 와이어. 마스킹 경계: 이 지점에서 redactSecretText 1회(원장 무변경). */
function toMaskedLLMMessage(m: SerializedMessage): LLMMessage {
  const stubbed = stubMailRow(m);
  const role: LLMMessage['role'] = m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user';
  return { role, content: redactSecretText(stubbed.content) };
}

function cut(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function oneLine(text: string, max: number): string {
  return cut(text.replace(/\s+/g, ' '), max);
}

// ── deterministic handoff ───────────────────────────────────────────────────────────────────────────────────────

/** A bus commitment as the handoff lists it (src/op-context-bus BusEntry subset). */
export interface HandoffCommitment { id: string; at: string; body: string; owner?: string; due?: string; doneWhen?: string }

export interface DeterministicHandoffInput {
  rows: readonly SerializedMessage[];
  now: number;
  policy: RotationPolicy;
  /** This turn's volatile blocks — the WORLD block is picked from them. */
  volatileBlocks?: readonly string[];
  /** Open bus commitments of the seat (already filtered to the seat). */
  busCommitments?: readonly HandoffCommitment[];
}

export interface DeterministicHandoffParts {
  world: string | null;
  commitments: string[];
  decisions: string[];
  prs: string[];
  recentTurns: string[];
}

const DECISION_ID = /\bD-(\d{8})-(\d{2,3})\b/g;
// PR numbers are five digits today (#40831); six-digit mail ids (#135458) are not PRs.
const PR_REF = /(?:\/pull\/|(?<![\w&#])#)(\d{5})(?!\d)/g;

function localYmd(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function rowTexts(row: SerializedMessage): string[] {
  const out = [row.content];
  if (row.role === 'tool' && typeof row.toolArgs === 'string') out.push(row.toolArgs);
  return out;
}

/** Pure: the parts of the deterministic handoff, each already bounded by the policy. */
export function deterministicHandoffParts(input: DeterministicHandoffInput): DeterministicHandoffParts {
  const { rows, now, policy } = input;
  const world = (() => {
    const block = (input.volatileBlocks ?? []).find((b) => /^\s*## WORLD\b/m.test(b));
    return block && policy.worldChars > 0 ? cut(block, policy.worldChars) : null;
  })();

  // Decision ids of today and yesterday (local) — newest mention first, each with the line it appeared on.
  const days = new Set([localYmd(now), localYmd(now - 86_400_000)]);
  const decisions: string[] = [];
  const seenDecision = new Set<string>();
  // PRs: newest mention first.
  const prs: string[] = [];
  const seenPr = new Set<string>();
  for (let i = rows.length - 1; i >= 0; i--) {
    for (const text of rowTexts(rows[i]!)) {
      for (const m of text.matchAll(DECISION_ID)) {
        const id = m[0];
        if (!days.has(m[1]!) || seenDecision.has(id) || decisions.length >= policy.decisionMax) continue;
        seenDecision.add(id);
        const line = text.slice(Math.max(0, text.lastIndexOf('\n', m.index!) + 1)).split('\n', 1)[0] ?? '';
        decisions.push(`- ${id} — ${oneLine(redactSecretText(line), 160)}`);
      }
      for (const m of text.matchAll(PR_REF)) {
        const pr = `#${m[1]}`;
        if (seenPr.has(pr) || prs.length >= policy.prMax) continue;
        seenPr.add(pr);
        const line = text.slice(Math.max(0, text.lastIndexOf('\n', m.index!) + 1)).split('\n', 1)[0] ?? '';
        prs.push(`- ${pr} — ${oneLine(redactSecretText(line), 140)}`);
      }
    }
  }

  // Open commitments: bus commitments of the seat · scheduled wakeups still due.
  const commitments: string[] = [];
  for (const c of input.busCommitments ?? []) {
    if (commitments.length >= policy.commitmentMax) break;
    if (now - Date.parse(c.at) > policy.commitmentWindowMs) continue;
    const meta = [c.owner ? `owner ${c.owner}` : '', c.due ? `due ${c.due}` : '', c.doneWhen ? `done when ${oneLine(c.doneWhen, 120)}` : '']
      .filter(Boolean).join(' · ');
    commitments.push(`- [bus ${c.id}] ${oneLine(redactSecretText(c.body), 240)}${meta ? ` (${meta})` : ''}`);
  }
  for (let i = rows.length - 1; i >= 0 && commitments.length < policy.commitmentMax; i--) {
    const row = rows[i]!;
    if (row.role !== 'tool' || row.toolName !== 'ScheduleWakeup' || typeof row.toolArgs !== 'string') continue;
    let args: { delaySeconds?: unknown; reason?: unknown } = {};
    try { args = JSON.parse(row.toolArgs) as typeof args; } catch { continue; }
    const delay = typeof args.delaySeconds === 'number' ? args.delaySeconds : NaN;
    const due = Date.parse(row.ts) + delay * 1000;
    if (!Number.isFinite(due) || due < now) continue;
    commitments.push(`- [wakeup due ${new Date(due).toISOString()}] ${oneLine(redactSecretText(String(args.reason ?? '')), 240)}`);
  }

  // Recent human turns verbatim, each with the reply shown after it.
  const recentTurns: string[] = [];
  for (let i = rows.length - 1; i >= 0 && recentTurns.length < policy.recentHumanTurns; i--) {
    const row = rows[i]!;
    if (!isHumanRow(row) || !row.content.trim()) continue;
    let reply = '';
    for (let j = i + 1; j < rows.length; j++) {
      const r = rows[j]!;
      if (isHumanRow(r)) break;
      if (r.role === 'assistant' && !r.goalInterim && r.content.trim()) { reply = r.replyDeltaFull ?? r.content; break; }
    }
    const turn = [`### ${row.ts} — human`, redactSecretText(cut(row.content, policy.humanTurnChars))];
    if (reply && policy.replyChars > 0) turn.push(`→ reply: ${oneLine(redactSecretText(reply), policy.replyChars)}`);
    recentTurns.push(turn.join('\n'));
  }
  recentTurns.reverse();
  return { world, commitments, decisions, prs, recentTurns };
}

export interface HandoffDocInput {
  parts: DeterministicHandoffParts;
  summary: string | null;
  summaryError?: string;
  archiveId: string;
  archivedRows: number;
  now: number;
  policy: RotationPolicy;
}

/** Pure: the handoff row. Fixed sections first; the recent turns fill what is left of `handoffMaxChars`, newest kept. */
export function renderHandoffDoc(input: HandoffDocInput): string {
  const { parts, policy } = input;
  const mode = input.summary ? 'summary' : 'deterministic';
  const head = [
    `<session_handoff at="${new Date(input.now).toISOString()}" mode="${mode}" archive="${input.archiveId}">`,
    `This session was rotated. The earlier record (${input.archivedRows} rows) is archived as session ${input.archiveId}`
      + ` — \`eln session show ${input.archiveId}\` reads it. Re-read sources before acting on anything below.`,
    ...(input.summaryError ? [`(summary unavailable: ${oneLine(input.summaryError, 160)} — deterministic handoff)`] : []),
  ].join('\n');
  const section = (title: string, lines: readonly string[], empty = '- none'): string =>
    `## ${title}\n${lines.length > 0 ? lines.join('\n') : empty}`;
  const fixed = [
    head,
    ...(input.summary ? [`## Summary\n${input.summary}`] : []),
    section('Open commitments', parts.commitments),
    section('Decisions (today · yesterday)', parts.decisions),
    section('PRs mentioned recently (check state before acting)', parts.prs),
    ...(parts.world ? [`## WORLD at rotation\n${parts.world}`] : []),
  ].join('\n\n');
  const tail = '</session_handoff>';
  let budget = policy.handoffMaxChars - fixed.length - tail.length - 64;
  const kept: string[] = [];
  for (let i = parts.recentTurns.length - 1; i >= 0; i--) {
    const t = parts.recentTurns[i]!;
    if (t.length + 2 > budget) break;
    kept.unshift(t);
    budget -= t.length + 2;
  }
  const turns = section(`Recent human turns (verbatim · last ${kept.length})`, kept);
  const doc = `${fixed}\n\n${turns}\n${tail}`;
  return doc.length <= policy.handoffMaxChars ? doc : `${doc.slice(0, policy.handoffMaxChars - tail.length - 2)}…\n${tail}`;
}

// ── summary (bounded) ───────────────────────────────────────────────────────────────────────────────────────────

/** 요약기 주입점 — 기본은 compactConversation 재사용(COMPACT_SYSTEM_PROMPT 그대로). */
export type RotationSummarizeFn = (
  history: LLMMessage[],
  opts: { systemPrompt: string; model?: string; timeoutMs?: number },
) => Promise<string>;

async function defaultSummarize(history: LLMMessage[], opts: { systemPrompt: string; model?: string; timeoutMs?: number }): Promise<string> {
  const result = await compactConversation(history, {
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  });
  return result.summary;
}

/** The summary or the reason there is none — never throws, never waits past `timeoutMs` (even for a summarizer that
 *  ignores its own deadline). */
async function boundedSummary(
  history: LLMMessage[],
  summarize: RotationSummarizeFn,
  opts: { model?: string; timeoutMs: number },
): Promise<{ summary: string | null; error?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const text = await Promise.race([
      summarize(history, { systemPrompt: getCompactSystemPrompt(), ...(opts.model ? { model: opts.model } : {}), timeoutMs: opts.timeoutMs }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('compact summarise timed out')), opts.timeoutMs); }),
    ]);
    let doc = redactSecretText(text ?? '').trim();
    if (!doc) return { summary: null, error: 'empty summary' };
    if (estimateTokens(doc) > CONTEXT_HANDOFF_MAX_TOKENS) {
      const maxChars = CONTEXT_HANDOFF_MAX_TOKENS * 4;
      doc = doc.length > maxChars ? `${doc.slice(0, maxChars)}\n…` : doc;
      while (estimateTokens(doc) > CONTEXT_HANDOFF_MAX_TOKENS && doc.length > 0) doc = doc.slice(0, Math.floor(doc.length * 0.9));
      doc = doc.trimEnd();
    }
    return { summary: doc };
  } catch (error) {
    return { summary: null, error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── bus (맥락 버스 handoff 한 줄 · fail-open) ──────────────────────────────────────────────────────────────────────

export interface RotationBus {
  seat: string;
  /** Open commitments of the seat (newest first). */
  commitments(): HandoffCommitment[];
  /** One `handoff` line in the seat's own space (not addressed — it wakes nobody). */
  post(body: string, refs: string[], key: string): void;
}

/** The seat's bus from the process folder (a seat pane) — null outside a seat. */
export function liveRotationBus(cwd = process.cwd()): RotationBus | null {
  try {
    const seat = (require('../seat/seat-boot-preamble.js') as typeof import('../seat/seat-boot-preamble.js')).detectSeat(cwd)?.seat ?? null;
    if (!seat) return null;
    const stateRoot = (require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js')).elanousStateRoot();
    return rotationBusAt(stateRoot, seat);
  } catch { return null; }
}

export function rotationBusAt(stateRoot: string, seat: string): RotationBus {
  const bus = require('../op-context-bus/bus.js') as typeof import('../op-context-bus/bus.js');
  const { busOwnSpace } = require('../op-context-bus/spaces.js') as typeof import('../op-context-bus/spaces.js');
  const own = busOwnSpace(seat);
  const S = seat.toUpperCase();
  return {
    seat: S,
    commitments: () => {
      const spaces = [...new Set([own, bus.BUS_DEFAULT_SPACE])];
      const items = spaces.flatMap((space) => { try { return bus.readBus(stateRoot, space); } catch { return []; } });
      return items
        .filter((i) => i.type === 'commitment' && ((i.owner ?? '').toUpperCase() === S || i.from.toUpperCase() === S))
        .sort((a, b) => b.at.localeCompare(a.at))
        .map((i) => ({ id: i.id, at: i.at, body: i.body, ...(i.owner ? { owner: i.owner } : {}), ...(i.due ? { due: i.due } : {}), ...(i.doneWhen ? { doneWhen: i.doneWhen } : {}) }));
    },
    post: (body, refs, key) => { bus.busPost(stateRoot, { type: 'handoff', from: S, body, refs, key }, { space: own }); },
  };
}

// ── rotation ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RotationAttemptOpts {
  sessionId: string;
  /** 진행 턴 중(true)이면 절대 교대하지 않는다 — 세션 스왑은 턴 경계에서만. */
  turnInFlight: boolean;
  turnCount?: number;
  lastHumanTurnAnswered?: boolean;
  modelId?: string;
  summarizerModel?: string;
  summarizeFn?: RotationSummarizeFn;
  root?: string;
  /** This turn's volatile blocks (the WORLD block goes into the handoff). */
  volatileBlocks?: readonly string[];
  /** The seat's context bus — undefined = from the process folder · null = none. */
  bus?: RotationBus | null;
  policy?: RotationPolicy;
  now?: () => number;
}

export interface RotationAttemptResult {
  rotated: boolean;
  reason: string;
  /** The session holding the old record. The live session id does not change. */
  archiveId?: string;
  mode?: 'summary' | 'deterministic';
  summaryError?: string;
  handoffChars?: number;
  handoffTokens?: number;
}

/** Test seam — the runTurn path passes no policy/summarizer/bus; a sim sets them here (cleared by
 *  resetRotationStateForTest). Explicit opts always win. */
let testSeam: Pick<RotationAttemptOpts, 'policy' | 'summarizeFn' | 'bus' | 'now'> = {};
export function setRotationTestSeam(seam: Pick<RotationAttemptOpts, 'policy' | 'summarizeFn' | 'bus' | 'now'>): void { testSeam = seam; }

export async function attemptSessionRotation(input: RotationAttemptOpts): Promise<RotationAttemptResult> {
  const opts: RotationAttemptOpts = { ...testSeam, ...input };
  // 진행 턴 중 교대 금지 — 훅은 streak 기록만 하고 교체는 하지 않는다.
  if (opts.turnInFlight) return { rotated: false, reason: 'turn-in-flight' };
  const policy = opts.policy ?? loadRotationPolicy();
  const now = opts.now ?? Date.now;
  const id = opts.sessionId;
  try {
    const loaded = loadSession(id, opts.root);
    if (!loaded) return { rotated: false, reason: 'session-not-found' };
    // Cooldown — persisted, so a restarted process does not rotate the same session again at once (11-29: the
    // in-memory «already rotated» set was lost on every restart).
    const last = loaded.meta.rotation?.at ? Date.parse(loaded.meta.rotation.at) : NaN;
    if (Number.isFinite(last) && now() - last < policy.cooldownMs) return { rotated: false, reason: 'cooldown' };
    const failed = failedAt.get(id);
    if (failed !== undefined && now() - failed < policy.cooldownMs) return { rotated: false, reason: 'cooldown' };

    const snapshot = loaded.messages;
    const convo = snapshot.filter((m) => !isAuditRow(m));
    const streak = getNoOpRotationStreak(id);
    const turnCount = opts.turnCount ?? convo.filter(isHumanRow).length;
    const lastHumanTurnAnswered = opts.lastHumanTurnAnswered
      ?? (convo.length === 0 || convo[convo.length - 1]!.role !== 'user' || !isHumanRow(convo[convo.length - 1]!));
    const recordTokens = measureRecordTokens(convo);
    const due = shouldRotate({ noOpStreak: streak, turnCount, turnInFlight: false, lastHumanTurnAnswered }, {
      noOpStreak: policy.noOpStreak, turnCap: policy.humanTurnCap,
    }) || (lastHumanTurnAnswered && recordTokens >= policy.recordTokens);
    if (!due) {
      return {
        rotated: false,
        reason: !lastHumanTurnAnswered ? 'human-turn-open' : turnCount >= policy.humanTurnCap ? 'turn-cap' : 'below-threshold',
      };
    }

    // ① the summary, bounded — its failure only changes what the handoff says.
    const model = resolveSummarizerModel(opts.modelId, opts.summarizerModel);
    const { summary, error: summaryError } = await boundedSummary(
      convo.map(toMaskedLLMMessage), opts.summarizeFn ?? defaultSummarize,
      { ...(model ? { model } : {}), timeoutMs: policy.summaryTimeoutMs },
    );
    const bus = opts.bus === undefined ? liveRotationBus() : opts.bus;
    let busCommitments: HandoffCommitment[] = [];
    try { busCommitments = bus?.commitments() ?? []; } catch { /* fail-open: the handoff lists none */ }

    // ② swap the record under the cross-process per-session lock (no unlocked fallback on timeout).
    const effectiveRoot = opts.root ?? sessionRoot();
    type SwapResult =
      | { ok: false; reason: 'session-not-found' | 'store-changed' | 'lock-timeout' }
      | { ok: true; archive: SessionMeta; doc: string; parts: ReturnType<typeof deterministicHandoffParts>; openLen: number; currentLen: number; mode: 'summary' | 'deterministic' };
    let swap: SwapResult;
    try {
      swap = withSessionLock(id, effectiveRoot, (): SwapResult => {
        const current = loadSession(id, effectiveRoot)?.messages;
        if (!current) return { ok: false, reason: 'session-not-found' };
        const prefixIntact = current.length >= snapshot.length
          && snapshot.every((row, i) => JSON.stringify(row) === JSON.stringify(current[i]));
        if (!prefixIntact) {
          debug.log('session.rotation', 'skipped', { sessionId: id, reason: 'store-prefix-changed' }, { level: 'warn' });
          return { ok: false, reason: 'store-changed' };
        }
        const at = now();
        const parts = deterministicHandoffParts({ rows: snapshot, now: at, policy, ...(opts.volatileBlocks ? { volatileBlocks: opts.volatileBlocks } : {}), busCommitments });
        const archive = createSession({
          title: oneLine(`[archive] ${loaded.meta.title}`, 80),
          provider: loaded.meta.provider,
          model: loaded.meta.model,
          // A telegram archive must not subscribe to the chat (createSession auto-subscribes telegram sources).
          source: loaded.meta.source === 'telegram' ? 'cli' : loaded.meta.source,
          forkedFromId: id,
        }, effectiveRoot);
        rewriteSessionMessages(archive.id, snapshot, effectiveRoot, 'rotation-archive');
        // The archive keeps the live session's owner and project — a member's record never becomes an unowned session.
        updateSessionMeta(archive.id, (m) => {
          m.rotatedArchiveOf = id;
          if (loaded.meta.ownerMemberId) m.ownerMemberId = loaded.meta.ownerMemberId;
          if (loaded.meta.ownerUnknown) m.ownerUnknown = true;
          if (loaded.meta.projectId !== undefined) m.projectId = loaded.meta.projectId;
          if (loaded.meta.origin) m.origin = loaded.meta.origin;
        }, effectiveRoot);
        const doc = renderHandoffDoc({
          parts, summary, ...(summaryError ? { summaryError } : {}), archiveId: archive.id, archivedRows: snapshot.length, now: at, policy,
        });
        // Rows after the last answer (the open machine turn · mail not answered yet) stay verbatim, then whatever was
        // appended while the summary ran.
        let lastAnswer = -1;
        for (let i = snapshot.length - 1; i >= 0 && lastAnswer < 0; i--) {
          if (snapshot[i]!.role === 'assistant' && !isAuditRow(snapshot[i]!)) lastAnswer = i;
        }
        const open = snapshot.slice(lastAnswer + 1);
        const handoffRow: SerializedMessage = { role: 'system', content: doc, ts: new Date(at).toISOString() };
        rewriteSessionMessages(id, [handoffRow, ...open, ...current.slice(snapshot.length)], effectiveRoot, 'rotation');
        const mode: 'summary' | 'deterministic' = summary ? 'summary' : 'deterministic';
        const prev: SessionMeta['rotation'] = loaded.meta.rotation;
        updateSessionMeta(id, (m) => {
          m.rotation = { at: new Date(at).toISOString(), archiveId: archive.id, mode, count: (prev?.count ?? 0) + 1, ...(summaryError ? { reason: oneLine(summaryError, 120) } : {}) };
        }, effectiveRoot);
        return { ok: true, archive, doc, parts, openLen: open.length, currentLen: current.length, mode };
      });
    } catch (lockErr) {
      if (lockErr instanceof SessionLockTimeoutError) {
        debug.log('session.rotation', 'skipped', { sessionId: id, reason: 'lock-timeout' }, { level: 'warn' });
        return { rotated: false, reason: 'lock-timeout' };
      }
      throw lockErr;
    }
    if (!swap.ok) return { rotated: false, reason: swap.reason };
    const { archive, doc, parts, openLen, currentLen, mode } = swap;
    const at = now();
    clearRotationStreak(id);
    failedAt.delete(id);
    const handoffTokens = estimateTokens(doc);
    try {
      bus?.post(
        `session rotated (${mode}${summaryError ? ` · summary: ${oneLine(summaryError, 60)}` : ''}) · ${snapshot.length} rows → archive ${archive.id.slice(0, 8)}`
          + ` · handoff ${doc.length} chars · decisions ${parts.decisions.length} · commitments ${parts.commitments.length} · PRs ${parts.prs.length}`,
        [`session:${id}`, `archive:${archive.id}`],
        `session-rotation:${id}:${new Date(at).toISOString()}`,
      );
    } catch (error) {
      debug.log('session.rotation', 'bus-failed', { sessionId: id, error: String(error).slice(0, 200) }, { level: 'warn' });
    }
    debug.log('session.rotation', 'rotated', {
      sessionId: id, archiveId: archive.id, mode, ...(summaryError ? { summaryError } : {}),
      archivedRows: snapshot.length, keptRows: openLen + currentLen - snapshot.length,
      recordTokens, handoffChars: doc.length, handoffTokens,
      decisions: parts.decisions.length, commitments: parts.commitments.length, prs: parts.prs.length,
    }, { level: 'info' });
    return { rotated: true, reason: 'rotated', archiveId: archive.id, mode, ...(summaryError ? { summaryError } : {}), handoffChars: doc.length, handoffTokens };
  } catch (error) {
    failedAt.set(id, now());
    debug.log('session.rotation', 'error', {
      sessionId: id,
      error: error instanceof Error ? error.message : String(error),
    }, { level: 'warn' });
    return { rotated: false, reason: 'error' };
  }
}

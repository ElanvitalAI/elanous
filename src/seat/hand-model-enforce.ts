// HAND-MODEL-ENFORCE (P0 accelerator · 대표 12-01) — 수호자 틱의 손 탭 모델 준수 스윕.
// 실측 12-01 17:4x: «terra = OP 전용» 결정 뒤 6시간 — eln 손 15 + TC·UX·MK terra · HAND-26~30 sol. 정책
// (llm/hands.yaml · #41273·#41426)은 새 배정의 모델만 정하고 돌고 있는 탭은 기동 모델 그대로 — 집행자가 없었다.
// 이 스윕이 그 집행자다: els 탭 모델(등록부 지시문 ⊕ 기동 커맨드라인 — 세션 선택은 프로세스 안이라 못 읽는다)을
// 공급 계획(지금 walk — 국면 전환은 다른 pick을 낸다)과 대조하고, 어긋난 eln 탭의 지시문(seat-model/<SEAT>.json)을
// 다시 쓴다. 전환은 항상 손 TUI 자신의 턴 시작 적용(applySeatModelDirective — 매 local-chat 턴)이 이루므로
// 턴 경계 밖 타이핑이 없다(«Steer applied» 결함은 turn-typeahead 드레인 가드가 막는다).
//   ok      — 지금 pick 그대로(다음 턴에도 같은 모델).
//   switch  — 지시문 재기록 + 영수(seat-model/enforce-receipts.jsonl) → 다음 턴 경계 적용.
//   card    — OP 카드: claude 탭(--model 기동 값 · 재실행으로만 전환) · 비-eln 탭(재실행) · 30분+ 장기 턴
//             (경계가 틱 창 밖) · pick 없음(공급 절벽 — 눈먼 전환 금지).
//   exempt  — OP 좌석(terra = OP 전용 · hands.yaml TERRA-OP-ONLY)은 자동 전환 금지.
// 운영 readback: «정책 밖 모델 탭 n(…)»(0 = green) — 가디언 KPI out_of_policy_model_tabs at_most 0.

import { isSeatCoordinator } from '../kit/seat-area/index.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { llmUsageCachePath, parseLlmUsageSnapshot } from '../statusline/sources/llm-usage.js';
import {
  accountCap,
  pickHandModel,
  readSeatModelDirective,
  seatModelPath,
  usedShareFromSnapshot,
  writeSeatModelDirective,
  type DifficultyTier,
  type HandPick,
  type PickHandOptions,
  type SeatModelDirective,
} from './model-by-difficulty.js';

/** 한 탭 관측 행 — els 등록부(panes ls)의 hand 행. */
export interface HandModelTabRow {
  /** 좌석 id — 'HAND-07'(OP 좌석은 exempt) */
  readonly seat: string;
  /** panes.kind — 'eln' | 'claude' | 'codex' | 'other' | …(없으면 eln 계열로 본다) */
  readonly runtime?: string;
  /** 관측 모델 — 지시문(없으면 기동 커맨드라인)에서 온 값: 'or-glm' · 'opus' · 'gpt-6.1-terra' · … */
  readonly model: string;
  /** 칸 id — 없으면 지시문의 칸 그대로 */
  readonly cell?: string;
  /** 칸 티어 — 지시문이 없을 때의 기본 walk 티어 */
  readonly tier?: DifficultyTier;
  /** 진행 중 턴의 나이(ms) — 없으면(idle) 경계는 곧 온다 */
  readonly busyMs?: number;
  /** HAND-BRAIN-KEEP-SUB (c): the federation host of a REMOTE pane — its live model comes only from the pane's own report
   *  (this host's directive file never reaches it) · absent = a local pane. */
  readonly host?: string;
}

export const HAND_MODEL_ENFORCE_BY = 'hand-model-enforce';

/** POLICY-PACK — 스윕의 창·상한은 정책 팩(YAML-first): graphs/policies/hand-model-enforce.yaml · 이름으로 읽는다. */
export const handModelEnforcePolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'hand-model-enforce.yaml');

export interface HandModelEnforcePolicy {
  /** 이보다 오래 도는 턴은 틱 창 안에 경계가 없다 → OP 카드(눈먼 전환 금지). */
  readonly longTurnCardMs: number;
}

const policyNum = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`hand-model-enforce policy: ${key} must be a positive number`);
  }
  return v;
};

/** Parse + validate (pure). A missing or malformed value throws — a broken policy is loud, never silently defaulted. */
export function parseHandModelEnforcePolicy(text: string): HandModelEnforcePolicy {
  const y = (parse(text) ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const e = y.enforce ?? {};
  return { longTurnCardMs: policyNum(e.long_turn_card_min, 'enforce.long_turn_card_min') * 60_000 };
}

let policyCache: { path: string; policy: HandModelEnforcePolicy } | null = null;
export function loadHandModelEnforcePolicy(path = handModelEnforcePolicyPath()): HandModelEnforcePolicy {
  if (policyCache?.path === path) return policyCache.policy;
  if (!existsSync(path)) throw new Error(`hand-model-enforce policy missing: ${path}`);
  const policy = parseHandModelEnforcePolicy(readFileSync(path, 'utf8'));
  policyCache = { path, policy };
  return policy;
}

export interface HandModelEnforceEnv {
  /** 인스턴스 루트 — seat-model/ 원장(directives ⊕ receipts)이 산다 */
  readonly root: string;
  /** 라이브 사용량 점유 — (provider) => 0..1 | null(claim walk와 같은 값) */
  readonly usedShare: (provider: string) => number | null;
  /** claude 손의 공급 계획 모델(hands.yaml claude_code.launch.model) */
  readonly claudeLaunchModel: string;
  /** OP 좌석 id — 자동 전환 금지(terra = OP 전용) */
  readonly opSeat: string;
  /** 팩 워크(기본 pickHandModel) — 시험에서 주입 */
  readonly pick?: (tier: DifficultyTier, usedShare: (provider: string) => number | null, opts?: PickHandOptions) => HandPick;
  /** 이번 틱 시각 */
  readonly now: Date;
  /** true = 판정·영수만 계산(지시문·원장은 그대로) — dry readback */
  readonly dry?: boolean;
}

export interface HandModelEnforceReceipt {
  readonly schema: 1;
  readonly id: string;
  readonly at: string;
  readonly seat: string;
  readonly from: string;
  readonly to: string;
  readonly provider: string;
  readonly tier: DifficultyTier;
  readonly cell?: string;
  readonly by: typeof HAND_MODEL_ENFORCE_BY;
}

export type HandModelVerdict =
  | { readonly kind: 'ok'; readonly seat: string; readonly model: string; readonly expected: string }
  | { readonly kind: 'exempt'; readonly seat: string; readonly model: string; readonly why: 'op-seat' | 'coordinator' | 'agy-subscription' }
  | {
      readonly kind: 'switch';
      readonly seat: string;
      readonly from: string;
      readonly to: string;
      readonly provider: string;
      readonly tier: DifficultyTier;
      readonly cell?: string;
      readonly note?: string;
      readonly receipt: HandModelEnforceReceipt;
      readonly dry: boolean;
    }
  | {
      readonly kind: 'card';
      readonly seat: string;
      readonly from: string;
      readonly expected: string;
      readonly why: 'claude-spawn' | 'spawn' | 'long-turn' | 'no-pick' | 'remote' | 'remote-unobserved';
      readonly card: string;
    };

export interface HandModelEnforceResult {
  readonly verdicts: readonly HandModelVerdict[];
  /** KPI «정책 밖 모델 탭 수» — switch⊕card 행 수(ok·exempt 제외) */
  readonly outOfPolicy: number;
  readonly receipts: readonly HandModelEnforceReceipt[];
  /** 운영 readback — 첫 줄 «정책 밖 모델 탭 n(…)» + 좌석별 줄 */
  readonly lines: readonly string[];
}

/** 영수 원장 경로 — <root>/seat-model/enforce-receipts.jsonl */
export const handModelEnforceReceiptPath = (root: string): string => join(root, 'seat-model', 'enforce-receipts.jsonl');

/** 영수 원장 읽기(오래된 순 · 없으면 빈). */
export function readHandModelEnforceReceipts(root: string): readonly HandModelEnforceReceipt[] {
  try {
    return readFileSync(handModelEnforceReceiptPath(root), 'utf8')
      .split('\n')
      .filter(line => line.trim())
      .map(line => JSON.parse(line) as HandModelEnforceReceipt)
      .filter(r => r && r.schema === 1 && r.by === HAND_MODEL_ENFORCE_BY);
  } catch {
    return [];
  }
}

/** 관측 문자열(맨 모델 이름 또는 provider/model)이 pick과 같은 모델인가 — 대소문자 무시. */
export function sameHandModel(observed: string, pick: { readonly provider?: string; readonly model?: string }): boolean {
  const bare = String(pick.model ?? '').trim().toLowerCase();
  const o = String(observed ?? '').trim().toLowerCase();
  if (!bare || !o) return false;
  const withProvider = pick.provider ? `${pick.provider.toLowerCase()}/${bare}` : '';
  return o === bare || o === withProvider || o.endsWith(`/${bare}`);
}

export const isHandSeat = (seat: string): boolean => /^HAND[-_]/i.test(String(seat ?? '').trim()) && !isSeatCoordinator(seat);
const isClaudeRuntime = (runtime: string | undefined): boolean => /^claude/i.test(String(runtime ?? ''));
const isAgyRuntime = (runtime: string | undefined): boolean => /^agy$/i.test(String(runtime ?? '').trim());
const isElnRuntime = (runtime: string | undefined): boolean => String(runtime ?? 'eln').trim().toLowerCase() === 'eln';

/** 안전 점유 스냅샷 로더 — 캐시 파일이 아직 없거나 깨졌어도 throw 대신 미관측(null)으로 fallback. */
export function readUsedShareLive(usagePath = llmUsageCachePath()): (provider: string) => number | null {
  try {
    if (!existsSync(usagePath)) return () => null;
    const snap = parseLlmUsageSnapshot(readFileSync(usagePath, 'utf8'));
    return (provider: string) => usedShareFromSnapshot(snap, provider);
  } catch {
    return () => null;
  }
}

/**
 * BRAIN-SUPPLIER-BYPASS (대표 12-18 18:2x · r1 ①): the ONE mix draw seed for a hand — launch (resolveHandSupplyModel), the enforce
 * sweep (enforceHandModelPolicy) and the claim directive (model-by-difficulty directiveFor · seed = the cell) agree: the seat's
 * current cell when it has one, else the seat id. Same seed + same live mix row = same pick, so the sweep never undoes a launch.
 */
export function handPickSeed(seat: string, cell?: string | null): string {
  const c = String(cell ?? '').trim();
  return c || String(seat ?? '').trim().toUpperCase();
}

/**
 * 새 탭 기동(els seat · update-seat · seat boot)의 공급 계획 모델 계산.
 * HAND-* 좌석에 대해 현재 지시문의 티어(없으면 medium)로 라이브 walk(pickHandModel)를 실행한다 —
 * 낡은 지시문(예: 옛 정책 모델)이어도 지금 공급 계획의 pick을 반환한다.
 */
export function resolveHandSupplyModel(
  seat: string,
  opts: {
    readonly root?: string;
    readonly usedShare?: (provider: string) => number | null;
    readonly pick?: typeof pickHandModel;
    readonly defaultTier?: DifficultyTier;
    /** BRAIN-SUPPLIER-BYPASS (대표 12-18 18:2x): the mix draw seed — with it the tier's mix.yaml row (base × pace × phase) picks the
     *  first model, like a cell claim (directiveFor). Without one the walk took the plan order as written and every new hand opened
     *  on its first entry (codex terra · 28 of 29 live eln hands 12-18). Absent = handPickSeed(seat, the directive's cell). */
    readonly seed?: string;
  } = {},
): { readonly provider: string; readonly model: string } | null {
  const normalized = String(seat ?? '').trim().toUpperCase();
  if (!isHandSeat(normalized)) return null;
  const prior = opts.root ? readSeatModelDirective(opts.root, normalized) : null;
  const tier: DifficultyTier = prior?.tier ?? opts.defaultTier ?? 'medium';
  const pick = opts.pick ?? pickHandModel;
  const share = opts.usedShare ?? readUsedShareLive();
  const seed = opts.seed ?? handPickSeed(normalized, prior?.cell);
  const picked = pick(tier, share, { use: 'implementation', seed });
  if (picked.none) return null;
  return { provider: picked.provider, model: picked.model };
}

/**
 * HAND-BRAIN-KEEP-SUB (a · 대표 12-03 17:5x CROWN-20261203-1750-HAND-MIX): a restart (update-seat --in-place · stale build) carried
 * the supply-plan pick over the session's own brain — 15 remote hands on claude/codex subscription came back on paid OpenRouter
 * GLM. Pure: which subscription brain is this session provider? `claude:`/`agy:` ACP refs and the codex provider are; anything
 * else (OpenRouter · zai plan · grok · an empty provider) is not a «keep» brain. null = not a subscription brain.
 */
export function subscriptionBrainOf(p: { readonly provider?: string; readonly model?: string } | null | undefined): 'acp-claude' | 'acp-agy' | 'codex' | null {
  if (!p) return null;
  const provider = String(p.provider ?? '').trim().toLowerCase();
  const model = String(p.model ?? '').trim().toLowerCase();
  const acp = (ref: string) => (ref.startsWith('claude:') ? 'acp-claude' as const : ref.startsWith('agy:') ? 'acp-agy' as const : null);
  return acp(model) ?? acp(provider)
    ?? (provider === 'openai-codex' || provider === 'codex' ? 'codex' : null);
}

/**
 * The provider a restarted hand launches on. The session's own brain wins when it is a USABLE subscription brain (codex with
 * its used share under the cap or unknown · an ACP claude/agy ref); the supply plan only fills when there is none. Pure — the
 * caller logs `why`.
 */
export function restartHandBrain(input: {
  readonly session: { readonly provider: string; readonly model?: string } | null | undefined;
  readonly supply: { readonly provider: string; readonly model?: string } | null;
  readonly usedShare?: (provider: string) => number | null;
  readonly cap?: number;
}): { readonly provider: { readonly provider: string; readonly model?: string } | null; readonly kept: boolean; readonly why: string } {
  const brain = subscriptionBrainOf(input.session);
  if (brain && input.session) {
    const used = brain === 'codex' ? (() => { try { return input.usedShare?.('openai-codex') ?? null; } catch { return null; } })() : null;
    const cap = input.cap ?? accountCap();
    if (used === null || used < cap) {
      return { provider: input.session, kept: true, why: `session brain ${brain} (${input.session.provider}/${input.session.model ?? '-'}) is a usable subscription${used === null ? ' — usage unknown' : ` at ${Math.round(used * 100)}%`} — kept over the supply plan` };
    }
    if (!input.supply) return { provider: input.session, kept: true, why: `session brain ${brain} at ${Math.round(used * 100)}% (cap ${Math.round(cap * 100)}%) but no supply pick — kept` };
    return { provider: input.supply, kept: false, why: `session brain ${brain} at ${Math.round(used * 100)}% (cap ${Math.round(cap * 100)}%) → supply plan ${input.supply.provider}/${input.supply.model ?? '-'}` };
  }
  if (input.supply) return { provider: input.supply, kept: false, why: `session brain ${input.session ? `${input.session.provider}/${input.session.model ?? '-'}` : 'none'} is not a subscription brain → supply plan ${input.supply.provider}/${input.supply.model ?? '-'}` };
  return { provider: input.session ?? null, kept: true, why: 'no supply pick — session provider kept' };
}

/**
 * 준수 스윕. 각 행을 지금 정책 pick(라이브 점유 위 같은 walk)과 대조해 판정하고, 어긋난 eln 탭의
 * 지시문을 다시 써 다음 턴 경계 적용로 전환한다. 순수(주입 env)·dry 아니면 지시문+영수 원장 append.
 */
export function enforceHandModelPolicy(rows: readonly HandModelTabRow[], env: HandModelEnforceEnv): HandModelEnforceResult {
  const pick = env.pick ?? pickHandModel;
  const opSeat = env.opSeat.trim().toUpperCase();
  const verdicts: HandModelVerdict[] = [];
  const receipts: HandModelEnforceReceipt[] = [];
  const outSeats: string[] = [];
  const lines: string[] = [];
  for (const row of rows) {
    const seat = String(row?.seat ?? '').trim().toUpperCase();
    if (!seat) continue;
    if (seat === opSeat) {
      verdicts.push({ kind: 'exempt', seat, model: row.model, why: 'op-seat' });
      lines.push(`${seat} ${row.model || '(?)'} — exempt(OP 좌석 — terra = OP 전용, 자동 전환 금지)`);
      continue;
    }
    if (isSeatCoordinator(seat)) {
      verdicts.push({ kind: 'exempt', seat, model: row.model, why: 'coordinator' });
      lines.push(`${seat} — coordinator keeps its seat model`);
      continue;
    }
    if (isAgyRuntime(row.runtime) && !String(row.model ?? '').trim()) {
      verdicts.push({ kind: 'exempt', seat, model: 'agy', why: 'agy-subscription' });
      lines.push(`${seat} agy — exempt(agy 구독 손 — 자체 연료 페이스)`);
      continue;
    }
    if (isClaudeRuntime(row.runtime)) {
      // claude 탭: 모델이 기동 커맨드에 붙는다(세션 안 지시문 경로가 없다) — 재실행 카드.
      if (sameHandModel(row.model, { model: env.claudeLaunchModel })) {
        verdicts.push({ kind: 'ok', seat, model: row.model, expected: env.claudeLaunchModel });
        lines.push(`${seat} ${row.model} — ok(claude_code.launch.model)`);
      } else {
        outSeats.push(seat);
        const card = `OP card — ${seat} claude 탭 ${row.model || '(?)'}(공급 계획 claude_code.launch.model ${env.claudeLaunchModel}) — 기동 --model 값이라 재실행으로만 전환`;
        verdicts.push({ kind: 'card', seat, from: row.model, expected: env.claudeLaunchModel, why: 'claude-spawn', card });
        lines.push(`${seat} ${row.model || '(?)'} → ${env.claudeLaunchModel} — ${card}`);
      }
      continue;
    }
    // eln 계열: 지시문(claim 행)의 티어로 라이브 walk 재실행 — 국면 전환은 다른 pick을 낸다.
    const prior = readSeatModelDirective(env.root, seat);
    const tier: DifficultyTier = prior?.tier ?? row.tier ?? 'medium';
    // r1 ①: the same seed as the launch and the claim — the sweep re-draws the same mix pick instead of the plan's first entry.
    const pickOut = pick(tier, env.usedShare, { use: 'implementation', seed: handPickSeed(seat, prior?.cell ?? row.cell) });
    const expected = pickOut.none ? String(pickOut.note) : `${pickOut.provider}/${pickOut.model}`;
    const same = !pickOut.none && sameHandModel(row.model, pickOut);
    if (!isElnRuntime(row.runtime)) {
      // codex·grok·other 패널: 모델이 기동 커맨드에 붙는다 — 지시문 경로가 없어 재실행 카드.
      if (same) {
        verdicts.push({ kind: 'ok', seat, model: row.model, expected });
        lines.push(`${seat} ${row.model} — ok(${tier} pick ${expected})`);
      } else {
        outSeats.push(seat);
        const card = `OP card — ${seat} ${row.runtime || '?'} 탭 ${row.model || '(?)'}(pick ${expected}) — 기동 커맨드 모델이라 재실행으로만 전환`;
        verdicts.push({ kind: 'card', seat, from: row.model, expected, why: 'spawn', card });
        lines.push(`${seat} ${row.model || '(?)'} → ${expected} — ${card}`);
      }
      continue;
    }
    // HAND-BRAIN-KEEP-SUB (c): a remote pane — this host's directive is a local file and never reaches it, and its model is
    // only what the pane reported. Unobserved = a card (never «ok» from a local directive) · a mismatch = a card for that host.
    if (row.host && !row.model) {
      outSeats.push(seat);
      const card = `OP card — ${seat}@${row.host} 원격 탭 모델 미관측(pane 보고 없음 · 이 호스트 지시문은 닿지 않는다) — ${row.host} 에서 eln seat model-enforce (pick ${expected})`;
      verdicts.push({ kind: 'card', seat, from: '', expected, why: 'remote-unobserved', card });
      lines.push(`${seat}@${row.host} (?) — ${card}`);
      continue;
    }
    if (same) {
      verdicts.push({ kind: 'ok', seat, model: row.model, expected });
      lines.push(`${seat}${row.host ? `@${row.host}` : ''} ${row.model} — ok(${tier} pick ${expected})`);
      continue;
    }
    if (row.host) {
      outSeats.push(seat);
      const card = `OP card — ${seat}@${row.host} ${row.model}(pick ${expected}) — 원격 탭: 이 호스트 지시문은 닿지 않는다 — ${row.host} 에서 eln seat model-enforce`;
      verdicts.push({ kind: 'card', seat, from: row.model, expected, why: 'remote', card });
      lines.push(`${seat}@${row.host} ${row.model} → ${expected} — ${card}`);
      continue;
    }
    outSeats.push(seat);
    if (pickOut.none) {
      const card = `OP card — ${seat} ${row.model || '(?)'} — 이 예산에 받아들일 ${tier} 모델이 없다(${expected}) — 눈먼 전환 금지, 지시문은 그대로`;
      verdicts.push({ kind: 'card', seat, from: row.model, expected, why: 'no-pick', card });
      lines.push(`${seat} — ${card}`);
      continue;
    }
    if ((row.busyMs ?? 0) >= loadHandModelEnforcePolicy().longTurnCardMs) {
      const card = `OP card — ${seat} ${row.model || '(?)'}(pick ${expected}) — ${Math.round((row.busyMs ?? 0) / 60_000)}분+ 턴 안: 틱 창 안에 경계가 없다 — OP가 끊거나 경계에 맡긴다`;
      verdicts.push({ kind: 'card', seat, from: row.model, expected, why: 'long-turn', card });
      lines.push(`${seat} — ${card}`);
      continue;
    }
    // switch: 같은 칸·티어에 새 pick으로 지시문 재기록 → 손 TUI 의 다음 턴 시작 적용 = 턴 경계 전환.
    const cell = prior?.cell ?? row.cell;
    const note = `${HAND_MODEL_ENFORCE_BY} re-pick(${tier} · 국면 전환)`;
    const directive: SeatModelDirective = {
      seat,
      cell: cell ?? '',
      tier,
      provider: pickOut.provider,
      model: pickOut.model,
      score: prior?.score ?? 0,
      reasons: prior?.reasons ?? [],
      note: pickOut.note ? `${pickOut.note} · ${note}` : note,
      by: HAND_MODEL_ENFORCE_BY,
      at: env.now.toISOString(),
    };
    const receipt: HandModelEnforceReceipt = {
      schema: 1,
      id: `${env.now.toISOString()}#${seat}`,
      at: env.now.toISOString(),
      seat,
      from: row.model,
      to: expected,
      provider: pickOut.provider,
      tier,
      ...(cell ? { cell } : {}),
      by: HAND_MODEL_ENFORCE_BY,
    };
    if (env.dry !== true) {
      writeSeatModelDirective(env.root, directive);
      try {
        mkdirSync(dirname(handModelEnforceReceiptPath(env.root)), { recursive: true });
      } catch {
        /* 이미 있으면 그대로 */
      }
      appendFileSync(handModelEnforceReceiptPath(env.root), `${JSON.stringify(receipt)}\n`);
    }
    receipts.push(receipt);
    verdicts.push({
      kind: 'switch',
      seat,
      from: row.model,
      to: expected,
      provider: pickOut.provider,
      tier,
      ...(cell ? { cell } : {}),
      note: directive.note,
      receipt,
      dry: env.dry === true,
    });
    lines.push(
      `${seat} ${row.model || '(?)'} → ${expected} — switch(${tier} pick · 지시문 재기록${env.dry === true ? ' · dry' : ''}) — 다음 턴 경계 적용`,
    );
  }
  const head = `정책 밖 모델 탭 ${outSeats.length}${outSeats.length ? `(${outSeats.join(',')})` : ''}`;
  return { verdicts, outOfPolicy: outSeats.length, receipts, lines: [head, ...lines.map(l => `  ${l}`)] };
}

const isAgyCommand = (argv: unknown): boolean => {
  if (!Array.isArray(argv) || argv.length === 0) return false;
  const bin = String(argv[0] ?? '').trim().toLowerCase();
  return bin === 'agy' || bin.endsWith('/agy') || bin.endsWith('/antigravity');
};

const busyMsFromStatus = (status: unknown, nowMs: number): number | undefined => {
  if (!status || typeof status !== 'object') return undefined;
  const s = status as { state?: unknown; since?: unknown };
  if (String(s.state ?? '').trim().toUpperCase() !== 'WORKING') return undefined;
  if (typeof s.since !== 'number' || !Number.isFinite(s.since)) return undefined;
  return Math.max(0, nowMs - s.since);
};

/** els 등록부 panes ls 행(row)에서 관측 행 만들기 — 라이브 보고 모델(pane.model) → 지시문 → 기동 커맨드라인 순서. */
export function handModelTabRowFromPane(
  pane: Record<string, unknown>,
  root: string,
  readDirectiveOrOpts:
    | ((root: string, seat: string) => SeatModelDirective | null)
    | {
        readonly readDirective?: (root: string, seat: string) => SeatModelDirective | null;
        readonly nowMs?: number;
      } = readSeatModelDirective,
): HandModelTabRow | null {
  const readDirective = typeof readDirectiveOrOpts === 'function' ? readDirectiveOrOpts : readDirectiveOrOpts.readDirective ?? readSeatModelDirective;
  const nowMs = typeof readDirectiveOrOpts === 'function' ? Date.now() : readDirectiveOrOpts.nowMs ?? Date.now();
  if (String(pane?.state ?? '').trim().toLowerCase() === 'exited') return null;
  const seat = String(pane?.seat ?? pane?.title ?? '').trim();
  if (!seat || !isHandSeat(seat)) return null;
  const reportedModel = typeof pane?.model === 'string' && pane.model.trim() ? pane.model.trim() : null;
  // HAND-BRAIN-KEEP-SUB (c): a federated remote pane (reach up/down · not local) — this host's directive file is not its brain.
  const host = typeof pane?.host === 'string' && pane.host.trim() && typeof pane?.reach === 'string' && pane.reach !== 'local' ? pane.host.trim() : null;
  const model = reportedModel ?? (host ? modelFromArgv(pane?.command) ?? '' : readDirective(root, seat)?.model ?? modelFromArgv(pane?.command) ?? modelFromArgv(pane?.fgCommand) ?? '');
  let runtime = typeof pane?.kind === 'string' ? pane.kind : undefined;
  if ((!runtime || runtime === 'other') && !model && (isAgyCommand(pane?.command) || isAgyCommand(pane?.fgCommand))) {
    runtime = 'agy';
  }
  const busyMs = busyMsFromStatus(pane?.status, nowMs);
  return { seat, ...(runtime ? { runtime } : {}), model, ...(busyMs !== undefined ? { busyMs } : {}), ...(host ? { host } : {}) };
}

/** 기동 커맨드라인(argv)에서 --model/-m 값 — 없으면 null. */
export function modelFromArgv(argv: unknown): string | null {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] ?? '');
    if ((a === '--model' || a === '-m') && i + 1 < argv.length) return String(argv[i + 1] ?? '') || null;
    if (a.startsWith('--model=')) return a.slice('--model='.length) || null;
  }
  return null;
}
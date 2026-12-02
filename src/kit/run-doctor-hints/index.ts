/**
 * RUN-DOCTOR-HINTS — implementation coach hints, structured failure burst clustering,
 * automatic RECOVERY phase entry via op-phase ledger, owner repair cards, batch hand hints,
 * NORMAL return with 1-line retro, and hint adoption KPI tracking.
 *
 * Clustering uses structured keys (kind · stage · cls · code) — never brittle free-text regex grounding.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { requestRecovery, resolveRecovery } from '../op-phase/live.js';
import type { Recipe } from '../recipe-book/index.js';

export interface RunDoctorHintsPolicy {
  readonly version: number;
  readonly cluster: {
    readonly thresholdCount: number;
    readonly windowMin: number;
    readonly recoveryWindowMin: number;
  };
  readonly hints: {
    readonly largeDiffLines: number;
    readonly largeDiffFiles: number;
    readonly repeatFailMin: number;
    readonly reviewFailMin: number;
    readonly silentMin: number;
    readonly adoptionWindowMin: number;
  };
  readonly ownerMap: Readonly<Record<string, string>>;
}

export const RUN_DOCTOR_HINTS_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/run-doctor-hints.yaml');

const DEFAULT_HINTS_POLICY: RunDoctorHintsPolicy = {
  version: 1,
  cluster: { thresholdCount: 5, windowMin: 30, recoveryWindowMin: 30 },
  hints: {
    largeDiffLines: 400,
    largeDiffFiles: 8,
    repeatFailMin: 2,
    reviewFailMin: 2,
    silentMin: 15,
    adoptionWindowMin: 60,
  },
  ownerMap: {
    pregate: 'GUARDIAN',
    ratchet: 'TC',
    review: 'JUDGE-BUTLER',
    land: 'TRAIN-MANAGER',
    rail: 'RELEASE-ROCKET',
    infra: 'GUARDIAN',
    default: 'TC',
  },
};

export function loadRunDoctorHintsPolicy(path = RUN_DOCTOR_HINTS_POLICY_PATH): RunDoctorHintsPolicy {
  if (!existsSync(path)) return DEFAULT_HINTS_POLICY;
  try {
    const raw = parseYaml(readFileSync(path, 'utf8')) as {
      version?: unknown;
      cluster?: Record<string, unknown>;
      hints?: Record<string, unknown>;
      owner_map?: Record<string, unknown>;
    } | null;
    if (!raw || typeof raw !== 'object') return DEFAULT_HINTS_POLICY;
    const pos = (v: unknown, fb: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fb);
    const ownerMap: Record<string, string> = { ...DEFAULT_HINTS_POLICY.ownerMap };
    if (raw.owner_map && typeof raw.owner_map === 'object') {
      for (const [k, v] of Object.entries(raw.owner_map)) {
        if (typeof v === 'string' && v.trim()) ownerMap[k.toLowerCase()] = v.trim().toUpperCase();
      }
    }
    return {
      version: pos(raw.version, DEFAULT_HINTS_POLICY.version),
      cluster: {
        thresholdCount: pos(raw.cluster?.threshold_count, DEFAULT_HINTS_POLICY.cluster.thresholdCount),
        windowMin: pos(raw.cluster?.window_min, DEFAULT_HINTS_POLICY.cluster.windowMin),
        recoveryWindowMin: pos(raw.cluster?.recovery_window_min, DEFAULT_HINTS_POLICY.cluster.recoveryWindowMin),
      },
      hints: {
        largeDiffLines: pos(raw.hints?.large_diff_lines, DEFAULT_HINTS_POLICY.hints.largeDiffLines),
        largeDiffFiles: pos(raw.hints?.large_diff_files, DEFAULT_HINTS_POLICY.hints.largeDiffFiles),
        repeatFailMin: pos(raw.hints?.repeat_fail_min, DEFAULT_HINTS_POLICY.hints.repeatFailMin),
        reviewFailMin: pos(raw.hints?.review_fail_min, DEFAULT_HINTS_POLICY.hints.reviewFailMin),
        silentMin: pos(raw.hints?.silent_min, DEFAULT_HINTS_POLICY.hints.silentMin),
        adoptionWindowMin: pos(raw.hints?.adoption_window_min, DEFAULT_HINTS_POLICY.hints.adoptionWindowMin),
      },
      ownerMap,
    };
  } catch {
    return DEFAULT_HINTS_POLICY;
  }
}

export type FailureKind = 'pregate' | 'ratchet' | 'review' | 'land' | 'rail' | 'infra' | 'run';

export interface StructuredFailureEvent {
  readonly at: string;
  readonly seat: string;
  readonly kind: FailureKind;
  readonly stage: string;
  readonly cls: string;
  readonly code?: string;
  readonly cell?: string;
  readonly pr?: number;
}

export interface FailureCluster {
  readonly cause: string;
  readonly kind: FailureKind;
  readonly count: number;
  readonly hands: readonly string[];
  readonly kinds: readonly string[];
  readonly owner: string;
  readonly firstAt: string;
  readonly lastAt: string;
  readonly cells: readonly string[];
  readonly prs: readonly number[];
}

const cleanToken = (raw: string | undefined): string =>
  (raw ?? 'unknown').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown';

/** Structured failure signature — purely from typed fields (kind · stage · cls · code), never free-text regex guessing. */
export function normalizeFailureSignature(ev: Pick<StructuredFailureEvent, 'kind' | 'stage' | 'cls' | 'code'>): string {
  const parts = [cleanToken(ev.kind), cleanToken(ev.stage), cleanToken(ev.cls)];
  if (ev.code && ev.code.trim()) parts.push(cleanToken(ev.code));
  return parts.join(':');
}

/** Resolve the domain repair owner for a failure kind / cause (liaison override first, then policy ownerMap). */
export function resolveCauseOwner(
  cause: string,
  kind: FailureKind,
  policy: RunDoctorHintsPolicy,
  liaisonOwner?: (cause: string, kind: FailureKind) => string | null | undefined,
): string {
  const fromLiaison = liaisonOwner?.(cause, kind);
  if (fromLiaison && fromLiaison.trim()) return fromLiaison.trim().toUpperCase();
  return policy.ownerMap[kind] ?? policy.ownerMap.default ?? 'TC';
}

/** Detect same-cause failure bursts inside the policy time window. */
export function clusterFailureBurst(
  events: readonly StructuredFailureEvent[],
  policy: RunDoctorHintsPolicy,
  now: Date,
  liaisonOwner?: (cause: string, kind: FailureKind) => string | null | undefined,
): FailureCluster[] {
  const cutoffMs = now.getTime() - policy.cluster.windowMin * 60_000;
  const groups = new Map<string, StructuredFailureEvent[]>();
  for (const ev of events) {
    const t = Date.parse(ev.at);
    if (!Number.isFinite(t) || t < cutoffMs || t > now.getTime() + 60_000) continue;
    const key = normalizeFailureSignature(ev);
    const list = groups.get(key) ?? [];
    list.push(ev);
    groups.set(key, list);
  }
  const clusters: FailureCluster[] = [];
  for (const [cause, list] of groups.entries()) {
    if (list.length < policy.cluster.thresholdCount) continue;
    const sorted = [...list].sort((a, b) => a.at.localeCompare(b.at));
    const primaryKind = sorted[0]!.kind;
    const hands = [...new Set(sorted.map(e => e.seat.toUpperCase()))].sort();
    const kinds = [...new Set(sorted.map(e => e.kind))].sort();
    const cells = [...new Set(sorted.flatMap(e => (e.cell ? [e.cell] : [])))].sort();
    const prs = [...new Set(sorted.flatMap(e => (typeof e.pr === 'number' ? [e.pr] : [])))].sort((a, b) => a - b);
    clusters.push({
      cause,
      kind: primaryKind,
      count: sorted.length,
      hands,
      kinds,
      owner: resolveCauseOwner(cause, primaryKind, policy, liaisonOwner),
      firstAt: sorted[0]!.at,
      lastAt: sorted[sorted.length - 1]!.at,
      cells,
      prs,
    });
  }
  return clusters.sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause));
}

export interface PastResolution {
  readonly cause: string;
  readonly pr?: number;
  readonly summary: string;
  readonly pitfall?: string;
}

export interface CoachKnowledge {
  readonly recipes?: readonly Pick<Recipe, 'id' | 'title' | 'lesson' | 'words' | 'manual'>[];
  readonly pastResolutions?: readonly PastResolution[];
  readonly neighborPrs?: readonly { readonly pr: number; readonly files: readonly string[]; readonly summary: string }[];
}

export interface StuckHandContext {
  readonly seat: string;
  readonly cell?: string;
  readonly pr?: number;
  readonly cause?: string;
  readonly silentMin?: number;
  readonly repeatFailCount?: number;
  readonly reviewFailRounds?: number;
  readonly pregateRedCount?: number;
  readonly diffLines?: number;
  readonly diffFiles?: readonly string[];
}

export type HintTrigger = 'silent' | 'repeat-fail' | 'review-fail-loop' | 'pregate-red-repeat' | 'large-diff';

export interface CoachHintCard {
  readonly id: string;
  readonly seat: string;
  readonly cell: string | null;
  readonly pr: number | null;
  readonly cause: string;
  readonly triggers: readonly HintTrigger[];
  readonly splitPlan: readonly string[];
  readonly recipeIds: readonly string[];
  readonly similarResolved: readonly string[];
  readonly pitfalls: readonly string[];
  readonly body: string;
  readonly issuedAt: string;
}

/** Build a concrete file-group split proposal when a hand's diff exceeds policy size limits. */
export function buildSplitPlan(files: readonly string[]): string[] {
  if (!files.length) return ['PR 1: core logic + unit test', 'PR 2: CLI / caller wiring + integration test'];
  const groups = new Map<string, string[]>();
  for (const f of files) {
    const parts = f.split('/').filter(Boolean);
    const key = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : (parts[0] ?? 'root');
    const arr = groups.get(key) ?? [];
    arr.push(f);
    groups.set(key, arr);
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
    .slice(0, 4)
    .map(([dir, list], idx) => `조각 ${idx + 1} (${dir} · ${list.length}파일): ${list.slice(0, 3).join(', ')}`);
}

/** Generate a targeted implementation-coach hint card for a struggling hand (null if no trigger fired). */
export function buildCoachHintCard(
  ctx: StuckHandContext,
  knowledge: CoachKnowledge,
  policy: RunDoctorHintsPolicy,
  now: Date,
): CoachHintCard | null {
  const triggers: HintTrigger[] = [];
  if ((ctx.silentMin ?? 0) >= policy.hints.silentMin) triggers.push('silent');
  if ((ctx.repeatFailCount ?? 0) >= policy.hints.repeatFailMin) triggers.push('repeat-fail');
  if ((ctx.reviewFailRounds ?? 0) >= policy.hints.reviewFailMin) triggers.push('review-fail-loop');
  if ((ctx.pregateRedCount ?? 0) >= policy.hints.repeatFailMin) triggers.push('pregate-red-repeat');
  const fileCount = ctx.diffFiles?.length ?? 0;
  if ((ctx.diffLines ?? 0) >= policy.hints.largeDiffLines || fileCount >= policy.hints.largeDiffFiles) {
    triggers.push('large-diff');
  }
  if (!triggers.length) return null;

  const cause = ctx.cause ?? triggers.join('+');
  const causeTokens = cause.toLowerCase().split(/[:_-]+/).filter(t => t.length >= 3);
  const matchedRecipes = (knowledge.recipes ?? []).filter(r => {
    const hay = `${r.id} ${r.title} ${r.lesson} ${r.words.join(' ')}`.toLowerCase();
    return causeTokens.some(tok => hay.includes(tok));
  });
  const recipeIds = matchedRecipes.slice(0, 3).map(r => r.id);

  const matchedPast = (knowledge.pastResolutions ?? []).filter(p => {
    const pCause = p.cause.toLowerCase();
    return pCause === cause.toLowerCase() || causeTokens.some(tok => pCause.includes(tok));
  });
  const similarResolved = matchedPast.slice(0, 3).map(p => `${p.pr ? `#${p.pr} ` : ''}${p.summary}`);

  const pitfalls: string[] = [];
  for (const r of matchedRecipes.slice(0, 2)) pitfalls.push(`${r.id}: ${r.lesson}`);
  for (const p of matchedPast.slice(0, 2)) if (p.pitfall) pitfalls.push(p.pitfall);
  if (ctx.diffFiles?.length && knowledge.neighborPrs?.length) {
    const fileSet = new Set(ctx.diffFiles);
    for (const nb of knowledge.neighborPrs) {
      const overlap = nb.files.filter(f => fileSet.has(f));
      if (overlap.length) pitfalls.push(`이웃 PR #${nb.pr} 파일 겹침(${overlap.slice(0, 2).join(', ')}) — ${nb.summary}`);
    }
  }

  const splitPlan = triggers.includes('large-diff') ? buildSplitPlan(ctx.diffFiles ?? []) : [];
  const issuedAt = now.toISOString();
  const id = `hint:${ctx.seat.toUpperCase()}:${cleanToken(cause)}:${issuedAt.slice(0, 16)}`;

  const parts = [
    `[RUN-DOCTOR 코치 힌트] ${ctx.seat.toUpperCase()}${ctx.cell ? ` · ${ctx.cell}` : ''}${ctx.pr ? ` #${ctx.pr}` : ''} (${triggers.join(', ')})`,
    `원인: ${cause}`,
    ...(splitPlan.length ? [`쪼개기 안: ${splitPlan.join(' | ')}`] : []),
    ...(recipeIds.length ? [`레시피: ${recipeIds.map(r => `eln recipe show ${r}`).join(' · ')}`] : []),
    ...(similarResolved.length ? [`과거 같은 꼴 해결: ${similarResolved.join(' · ')}`] : []),
    ...(pitfalls.length ? [`피할 함정: ${pitfalls.join(' · ')}`] : []),
  ];

  return {
    id,
    seat: ctx.seat.toUpperCase(),
    cell: ctx.cell ?? null,
    pr: ctx.pr ?? null,
    cause,
    triggers,
    splitPlan,
    recipeIds,
    similarResolved,
    pitfalls,
    body: parts.join('\n'),
    issuedAt,
  };
}

// ── Hint Ledger & Adoption KPI ────────────────────────────────────────────────────────────────────────────────────────────

export type HintLedgerRow =
  | { readonly type: 'issued'; readonly at: string; readonly hintId: string; readonly seat: string; readonly cause: string; readonly triggers: readonly HintTrigger[]; readonly recipeIds: readonly string[] }
  | { readonly type: 'outcome'; readonly at: string; readonly hintId: string; readonly seat: string; readonly adopted: boolean; readonly resolvedInMin: number | null; readonly resolution: 'adopted-resolved' | 'adopted-progress' | 'ignored' | 'expired' };

export const hintLedgerPath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'run-doctor', 'hints.jsonl');

export function readHintLedger(stateRoot: string): HintLedgerRow[] {
  const path = hintLedgerPath(stateRoot);
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        const row = JSON.parse(line) as Partial<HintLedgerRow>;
        return (row.type === 'issued' || row.type === 'outcome') && typeof row.hintId === 'string'
          ? [row as HintLedgerRow] : [];
      } catch {
        return [];
      }
    });
}

export function appendHintLedger(stateRoot: string, row: HintLedgerRow): void {
  const path = hintLedgerPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`, 'utf8');
}

export function recordHintIssued(stateRoot: string, card: CoachHintCard): boolean {
  const existing = readHintLedger(stateRoot);
  if (existing.some(r => r.type === 'issued' && r.hintId === card.id)) return false;
  appendHintLedger(stateRoot, {
    type: 'issued',
    at: card.issuedAt,
    hintId: card.id,
    seat: card.seat,
    cause: card.cause,
    triggers: card.triggers,
    recipeIds: card.recipeIds,
  });
  return true;
}

export function recordHintOutcome(
  stateRoot: string,
  input: {
    readonly hintId: string;
    readonly seat: string;
    readonly adopted: boolean;
    readonly resolvedInMin: number | null;
    readonly resolution: 'adopted-resolved' | 'adopted-progress' | 'ignored' | 'expired';
    readonly now?: Date;
  },
): void {
  appendHintLedger(stateRoot, {
    type: 'outcome',
    at: (input.now ?? new Date()).toISOString(),
    hintId: input.hintId,
    seat: input.seat.toUpperCase(),
    adopted: input.adopted,
    resolvedInMin: input.resolvedInMin,
    resolution: input.resolution,
  });
}

export interface HintAdoptionKpi {
  readonly issued: number;
  readonly tracked: number;
  readonly adopted: number;
  readonly adoptionRatePct: number | null;
  readonly medianResolveMin: number | null;
}

export function computeHintAdoptionKpi(rows: readonly HintLedgerRow[]): HintAdoptionKpi {
  const issuedIds = new Set(rows.filter(r => r.type === 'issued').map(r => r.hintId));
  const latestOutcome = new Map<string, Extract<HintLedgerRow, { type: 'outcome' }>>();
  for (const r of rows) {
    if (r.type === 'outcome') latestOutcome.set(r.hintId, r);
  }
  const outcomes = [...latestOutcome.values()];
  const adopted = outcomes.filter(o => o.adopted).length;
  const times = outcomes
    .map(o => o.resolvedInMin)
    .filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  const medianResolveMin = times.length === 0
    ? null
    : times.length % 2 === 1
      ? times[Math.floor(times.length / 2)]!
      : Math.round(((times[times.length / 2 - 1]! + times[times.length / 2]!) / 2) * 10) / 10;
  const adoptionRatePct = outcomes.length === 0 ? null : Math.round((adopted / outcomes.length) * 1000) / 10;
  return {
    issued: issuedIds.size,
    tracked: outcomes.length,
    adopted,
    adoptionRatePct,
    medianResolveMin,
  };
}

// ── End-to-End Doctor Coaching & Burst Recovery Orchestrator ─────────────────────────────────────────────────────────────

export interface DoctorCoachingPorts {
  readonly post: (key: string, to: string, body: string, kind: 'request' | 'info') => number | string | null | false;
  readonly liaisonOwner?: (cause: string, kind: FailureKind) => string | null | undefined;
}

export interface DoctorCoachingRunResult {
  readonly hintsSent: readonly CoachHintCard[];
  readonly clusters: readonly FailureCluster[];
  readonly recoveryTriggered: readonly { readonly cause: string; readonly incidentId: string; readonly desiredId: string | null; readonly owner: string; readonly affectedHands: readonly string[] }[];
  readonly recoveryResolved: readonly { readonly cause: string; readonly line: string }[];
  readonly kpi: HintAdoptionKpi;
}

/**
 * Run one RUN-DOCTOR coaching + burst-recovery pass:
 * 1. Issue targeted coach hint cards to stuck/struggling hands & record in hints.jsonl.
 * 2. Cluster same-cause failures within the policy window (structured keys).
 * 3. For each burst cluster: enter RECOVERY via op-phase (`requestRecovery`), notify OP (with cancel),
 *    card the domain repair owner, and send batch hint + hold advisory to every affected hand.
 * 4. Close any resolved RECOVERY causes back to NORMAL with a 1-line retro (`resolveRecovery`).
 */
export function evaluateDoctorCoachingAndRecovery(
  input: {
    readonly stateRoot: string;
    readonly now: Date;
    readonly stuckHands: readonly StuckHandContext[];
    readonly failures: readonly StructuredFailureEvent[];
    readonly knowledge: CoachKnowledge;
    readonly resolvedCauses?: readonly { readonly cause: string; readonly retro: string }[];
    readonly policy?: RunDoctorHintsPolicy;
  },
  ports: DoctorCoachingPorts,
): DoctorCoachingRunResult {
  const policy = input.policy ?? loadRunDoctorHintsPolicy();
  const hintsSent: CoachHintCard[] = [];

  for (const hand of input.stuckHands) {
    const card = buildCoachHintCard(hand, input.knowledge, policy, input.now);
    if (!card) continue;
    if (recordHintIssued(input.stateRoot, card)) {
      ports.post(`run-doctor-hint:${card.id}`, card.seat, card.body, 'info');
      hintsSent.push(card);
    }
  }

  const clusters = clusterFailureBurst(input.failures, policy, input.now, ports.liaisonOwner);
  const recoveryTriggered: Array<{ cause: string; incidentId: string; desiredId: string | null; owner: string; affectedHands: readonly string[] }> = [];

  for (const cluster of clusters) {
    const rec = requestRecovery(
      input.stateRoot,
      {
        cause: cluster.cause,
        count: cluster.count,
        hands: cluster.hands,
        owner: cluster.owner,
        kinds: cluster.kinds,
        cells: cluster.cells,
        prs: cluster.prs,
        by: 'RUN-DOCTOR',
        why: `같은 원인 폭증 ${cluster.count}건/${policy.cluster.windowMin}분 (${cluster.cause})`,
      },
      input.now,
    );
    // Repair card to the domain owner
    ports.post(
      `run-doctor-owner-repair:${cluster.cause}:${rec.incident}`,
      cluster.owner,
      `[RUN-DOCTOR → ${cluster.owner} · 폭증 수리 카드] 원인 ${cluster.cause} ${cluster.count}건/${policy.cluster.windowMin}분 · 영향 손 ${cluster.hands.join(', ')} · 사건 ${rec.incident} · 수습 국면 ${rec.desired ?? 'OP 대기'} — 원인 수리 뒤 해소 보고`,
      'request',
    );
    // Batch hint + hold advisory to every affected hand
    for (const seat of cluster.hands) {
      const batchCard = buildCoachHintCard(
        { seat, cause: cluster.cause, repeatFailCount: policy.hints.repeatFailMin },
        input.knowledge,
        policy,
        input.now,
      );
      if (batchCard && recordHintIssued(input.stateRoot, batchCard)) {
        ports.post(
          `run-doctor-batch-hint:${cluster.cause}:${seat}:${rec.incident}`,
          seat,
          `${batchCard.body}\n보류 안내: 같은 원인(${cluster.cause}) ${cluster.count}건 폭증으로 RECOVERY 국면 진입(수리 주인 ${cluster.owner}) — 수습 완료 전 재시도 보류`,
          'info',
        );
        hintsSent.push(batchCard);
      }
    }
    recoveryTriggered.push({
      cause: cluster.cause,
      incidentId: rec.incident,
      desiredId: rec.desired,
      owner: cluster.owner,
      affectedHands: cluster.hands,
    });
  }

  const recoveryResolved: Array<{ cause: string; line: string }> = [];
  for (const done of input.resolvedCauses ?? []) {
    const line = resolveRecovery(input.stateRoot, done.cause, 'RUN-DOCTOR', done.retro, input.now);
    recoveryResolved.push({ cause: done.cause, line });
  }

  const kpi = computeHintAdoptionKpi(readHintLedger(input.stateRoot));
  return { hintsSent, clusters, recoveryTriggered, recoveryResolved, kpi };
}

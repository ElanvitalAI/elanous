// ELAN-GAP-JUDGE-BUTLER-C8B2B885CB7C59B0: shared executor kind `yellow-green.judge` (no per-agent TS).
// Turns judge tick outputs (signed cells · expired/freed/proposed HOLDs · notSigned reasons · queue / review_waiting backlog)
// into a durable GraphOrganFile (`organs/yellow-green-judge.json`) with `acted`, reasoned `declined`, and closed-table `choices`
// so the Elan brain's table always offers `yellow-green-judge` when greens_per_hour / judge_queue_median_wait breach occurs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeGraphOrganFile, type GraphOrganFile } from '../../kit/elan-resident/contract.js';

export const YELLOW_GREEN_ORGAN_FILE = 'organs/yellow-green-judge.json';

export interface YellowGreenTickSnapshot {
  readonly at?: string;
  readonly signed?: readonly string[];
  readonly expired?: readonly string[];
  readonly freed?: readonly string[];
  readonly proposed?: readonly string[];
  readonly notSigned?: ReadonlyArray<{ readonly cell: string; readonly why: string }>;
  readonly kpi?: {
    readonly greensLastHour?: number;
    readonly queueButler?: number;
    readonly queueJud?: number;
    readonly queueEvidence?: number;
  };
}

export interface YellowGreenPlanInput {
  readonly at: string;
  readonly tick: YellowGreenTickSnapshot | null;
  readonly reviewWaiting: number | null;
  readonly unownedHolds?: ReadonlyArray<{ readonly id: string; readonly cell?: string; readonly why?: string }>;
  readonly extraActed?: ReadonlyArray<{ readonly target: string; readonly ok: boolean; readonly line: string }>;
}

/** Pure: tick judgment + review-loop backlog + unowned HOLDs -> organs/yellow-green-judge.json (acted | declined | choices). */
export function yellowGreenOrganRun(input: YellowGreenPlanInput): GraphOrganFile {
  const acted: Array<{ target: string; ok: boolean; line: string }> = [...(input.extraActed ?? [])];
  const tick = input.tick;
  for (const cell of tick?.signed ?? []) acted.push({ target: cell, ok: true, line: `${cell} 완료 조건 충족 · 초록 서명` });
  for (const id of tick?.expired ?? []) acted.push({ target: `hold:${id}`, ok: true, line: `만료 HOLD ${id} 정리` });
  for (const hand of tick?.freed ?? []) acted.push({ target: `freed:${hand}`, ok: true, line: `HOLD 해제로 손 ${hand} 풀림` });
  for (const prop of tick?.proposed ?? []) acted.push({ target: `hold:${prop}`, ok: true, line: `주인 없는/과다 HOLD ${prop} 판정·좁힘 제안` });

  const choices: Array<{ action: string; target: string; why: string }> = [];
  for (const ns of (tick?.notSigned ?? []).slice(0, 4)) {
    choices.push({ action: 'yellow-green-judge', target: ns.cell, why: `완료 조건 충족 노랑 칸 초록 서명 재판정 — ${ns.why.slice(0, 120)}` });
  }
  for (const h of (input.unownedHolds ?? []).slice(0, 3)) {
    choices.push({ action: 'yellow-green-judge', target: `hold:${h.id}`, why: `주인 없는 HOLD ${h.id}${h.cell ? `(${h.cell})` : ''} 판정·해제 — ${h.why ?? 'stale/unowned'}` });
  }
  const qButler = tick?.kpi?.queueButler ?? 0;
  const qJud = tick?.kpi?.queueJud ?? 0;
  const qEvidence = tick?.kpi?.queueEvidence ?? 0;
  const waitingTotal = (input.reviewWaiting ?? 0) + qButler + qJud + qEvidence;
  if (!choices.length && (waitingTotal > 0 || (tick?.kpi?.greensLastHour ?? 0) === 0)) {
    const detail = [
      input.reviewWaiting !== null ? `REVIEW-LOOP review_waiting=${input.reviewWaiting}` : null,
      qButler + qJud + qEvidence > 0 ? `queue butler=${qButler}·JUD=${qJud}·evidence=${qEvidence}` : null,
    ].filter(Boolean).join(' · ') || 'greensLastHour 0';
    choices.push({
      action: 'yellow-green-judge',
      target: input.reviewWaiting ? 'REVIEW-LOOP' : 'JUDGE-QUEUE',
      why: `완료 조건 충족 노랑 칸 초록 서명 및 주인 없는 HOLD 판정 (${detail})`,
    });
  }

  let declined: string | null = null;
  if (acted.length === 0) {
    const reasons: string[] = [];
    if (tick?.notSigned?.length) reasons.push(`서명 보류 ${tick.notSigned.length}(${tick.notSigned.slice(0, 2).map(x => `${x.cell}:${x.why.slice(0, 60)}`).join(' · ')})`);
    if (input.reviewWaiting !== null && input.reviewWaiting > 0) reasons.push(`REVIEW-LOOP review_waiting=${input.reviewWaiting}`);
    if (input.unownedHolds?.length) reasons.push(`주인 없는 HOLD ${input.unownedHolds.length}`);
    declined = reasons.length ? `노랑 칸 초록 서명 0 — ${reasons.join(' · ')}` : '이번 틱에 완료 조건을 채운 노랑 칸·주인 없는 HOLD 없음';
  }
  return {
    at: input.at,
    graph: 'yellow-green.judge',
    acted,
    declined,
    ...(choices.length ? { choices } : {}),
  };
}

export interface YellowGreenJudgeIo {
  readLastTick(stateRoot: string, agentId: string): YellowGreenTickSnapshot | null;
  readReviewWaiting(stateRoot: string): number | null;
  readUnownedHolds?(stateRoot: string): ReadonlyArray<{ readonly id: string; readonly cell?: string; readonly why?: string }>;
  judgeReadyCells?(stateRoot: string): Promise<ReadonlyArray<{ readonly target: string; readonly ok: boolean; readonly line: string }>> | ReadonlyArray<{ readonly target: string; readonly ok: boolean; readonly line: string }>;
}

const defaultIo: YellowGreenJudgeIo = {
  readLastTick(stateRoot, agentId) {
    try {
      const p = join(stateRoot, 'loop-agents', agentId, 'last-tick.json');
      return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as YellowGreenTickSnapshot : null;
    } catch { return null; }
  },
  readReviewWaiting(stateRoot) {
    try {
      const p = join(stateRoot, 'loop-agents', 'review-loop', 'last-tick.json');
      if (!existsSync(p)) return null;
      const raw = JSON.parse(readFileSync(p, 'utf8')) as { kpi?: { reviewWaiting?: unknown; review_waiting?: unknown } };
      const v = raw.kpi?.reviewWaiting ?? raw.kpi?.review_waiting;
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    } catch { return null; }
  },
};

export async function runYellowGreenJudgeWith(io: YellowGreenJudgeIo, o: { readonly stateRoot: string; readonly agentId: string; readonly nowMs?: number }): Promise<{ readonly summary: GraphOrganFile; readonly text: string }> {
  const nowMs = o.nowMs ?? Date.now();
  const at = new Date(nowMs).toISOString();
  const tick = io.readLastTick(o.stateRoot, o.agentId);
  const reviewWaiting = io.readReviewWaiting(o.stateRoot);
  const unownedHolds = io.readUnownedHolds?.(o.stateRoot) ?? [];
  const extraActed = await io.judgeReadyCells?.(o.stateRoot);
  const organ = yellowGreenOrganRun({ at, tick, reviewWaiting, unownedHolds, ...(extraActed ? { extraActed } : {}) });
  const home = join(o.stateRoot, 'loop-agents', o.agentId);
  writeGraphOrganFile(home, YELLOW_GREEN_ORGAN_FILE, organ);
  return {
    summary: organ,
    text: `yellow-green.judge: acted ${organ.acted.length}${organ.choices?.length ? ` · choices ${organ.choices.length}` : ''}${organ.declined ? ` (${organ.declined})` : ''}`,
  };
}

export async function runYellowGreenJudge(o: { readonly stateRoot: string; readonly agentId?: string; readonly nowMs?: number }): Promise<{ readonly summary: GraphOrganFile; readonly text: string }> {
  return runYellowGreenJudgeWith(defaultIo, { stateRoot: o.stateRoot, agentId: o.agentId ?? 'judge-butler', ...(o.nowMs !== undefined ? { nowMs: o.nowMs } : {}) });
}

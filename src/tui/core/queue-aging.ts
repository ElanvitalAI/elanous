/**
 * INBOX-1C-II (0.4.2) — seat-inbox aging: the queue's ordinary notice lane reuses TOX `priorityScore` through a mail→Task
 * adapter. No second scoring function and no new comparator: the order is `compareByPriority` itself.
 *
 * S: S8 baseline (seat-state TC/evidence/20261201/inbox-1c-2-s8-baseline-1507z.md, 24h prod ledger) — seat-mail waitMs
 *    p50 ≈5 s, p95 ≈107 s, p99 ≈518 s, max ≈33 min. The median flows; the tail starves (a low mail behind newer urgent ones).
 * C: deliveryOrder knew only `urgent > mail · seq`, so age never counted; TOX already had a starvation-aware score.
 * Q: how does age lift the tail without touching the median, and without a new ordering rule?
 * A: inside the ordinary notice lane (no mailRank · same delivery) the order is compareByPriority over the adapter
 *    (grade from urgent / mailClass, createdAt = enqueuedAt, now injected). Weights and grades live in
 *    graphs/policies/inbox-aging.yaml (TC: rank 10, age 2/min → low passes a new high after 10 min, medium after 5).
 *    Person input · mailRank 0/1/2 · steer stay fixed ahead (rules first); a missing policy = aging off (old order).
 *
 * 세 얼굴 — 사람: 오래 기다린 우편이 끝내 앞에 선다(사람 줄·왕관·대리인은 늘 맨 앞) · 운영: 가중값은 YAML 한 곳
 * (S8 재측정 뒤 숫자만 바꾼다) · 코드: priority.ts 무수정, 어댑터 하나.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { compareByPriority, PRIORITY_RANK, type PriorityWeights } from '../../task-orchestrator/priority.js';
import type { Task, TaskPriority } from '../../task-orchestrator/types.js';

export const INBOX_AGING_FILE = join(import.meta.dir, '../../../graphs/policies/inbox-aging.yaml');

export type InboxAgingGradeKey = 'urgent' | 'P0' | 'P1' | 'P2' | 'default';

export interface InboxAgingPolicy {
  /** Full TOX weight set: rank and age from the YAML, every other term off (mail has no descendants · goal · cost). */
  readonly weights: PriorityWeights;
  readonly grade: Readonly<Record<InboxAgingGradeKey, TaskPriority>>;
}

/** The queue item fields the adapter reads. */
export interface AgingNotice {
  readonly seq: number;
  readonly enqueuedAt: number;
  readonly urgent?: boolean;
  readonly mailClass?: 'P0' | 'P1' | 'P2';
}

const GRADE_KEYS: readonly InboxAgingGradeKey[] = ['urgent', 'P0', 'P1', 'P2', 'default'];
const isGrade = (v: unknown): v is TaskPriority => typeof v === 'string' && Object.hasOwn(PRIORITY_RANK, v);
const weight = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Pure: the policy from parsed YAML, or null (= aging off) when any value is missing or malformed. Fail-closed. */
export function inboxAgingPolicyFrom(raw: unknown): InboxAgingPolicy | null {
  if (!raw || typeof raw !== 'object') return null;
  const y = raw as Record<string, unknown>;
  const w = (y.weights ?? {}) as Record<string, unknown>;
  const g = (y.grade ?? {}) as Record<string, unknown>;
  const priorityRank = weight(w.priority_rank);
  const ageMinutes = weight(w.age_minutes);
  if (priorityRank === null || ageMinutes === null) return null;
  if (!GRADE_KEYS.every((k) => isGrade(g[k]))) return null;
  const grade = Object.fromEntries(GRADE_KEYS.map((k) => [k, g[k] as TaskPriority])) as Record<InboxAgingGradeKey, TaskPriority>;
  return { weights: { priorityRank, ageMinutes, descendants: 0, goalUrgency: 0, estimateUsd: 0 }, grade };
}

/** The shipped policy; unreadable / malformed → null (aging off). Never throws. */
export function readInboxAgingPolicy(path = INBOX_AGING_FILE): InboxAgingPolicy | null {
  try { return inboxAgingPolicyFrom(parseYaml(readFileSync(path, 'utf8'))); } catch { return null; }
}

/** The grade of one notice: the urgent flag first, then its seat-mail class, else the default. */
export function noticeGrade(item: AgingNotice, policy: InboxAgingPolicy): TaskPriority {
  if (item.urgent) return policy.grade.urgent;
  return item.mailClass ? policy.grade[item.mailClass] : policy.grade.default;
}

/**
 * The adapter: a notice as the Task fields priorityScore / compareByPriority read. The id is the seq, length-prefixed so
 * the final `id.localeCompare` tie-break keeps arrival order (`q10` would sort before `q9`).
 */
export function noticeAsTask(item: AgingNotice, policy: InboxAgingPolicy): Task {
  const seq = String(item.seq);
  const fields: Pick<Task, 'id' | 'createdAt' | 'priority'> = { id: `${seq.length}:${seq}`, createdAt: item.enqueuedAt, priority: noticeGrade(item, policy) };
  return fields as Task;
}

/** Order two notices of the same lane by TOX compareByPriority at `now` (higher score first · older first on a tie). */
export function agedNoticeOrder(a: AgingNotice, b: AgingNotice, policy: InboxAgingPolicy, now: number): number {
  return compareByPriority(noticeAsTask(a, policy), noticeAsTask(b, policy), { now, weights: policy.weights });
}

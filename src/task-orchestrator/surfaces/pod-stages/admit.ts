// SI-POD-STAGES-SPLIT (0.4.12 P1): mechanical split of Pod admission, naming, labeling,
// memory-tier parsing, placement classification, and review-provider lookup from self-implement-pod.ts.
import { createHash } from 'node:crypto';
import { debug } from '../../../debug/log.js';
import { NoLlmProviderAvailableError } from '../../../llm.js';
import type { GoalType as DeclaredGoalType } from '../../../self-implement/goal-author.js';
import { resolveRoleLlm } from '../../../user-config.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { PodPlacementKind } from '../pod-pool.js';

export const POD_MEMORY_TIERS = ['lite', 'standard', 'high'] as const;
export type PodMemoryTier = (typeof POD_MEMORY_TIERS)[number];
export type PodMemorySource =
  | 'option'
  | 'goal-line'
  | 'pwa-auto'
  | 'default'
  | 'parent-goal-line'
  | 'parent-pwa-auto'
  | 'advise'
  | 'goal-type-auto';

const PWA_PATH = /(?:^|[\s`'"(,·])apps\/pwa\//m;
const AFTER_LINE = /^[ \t]*(?:선행|after)[ \t]*:[ \t]*(#?[1-9]\d*|[a-f0-9]{16})[ \t]*\r?$/im;

/** Job·Secret 이름 — 런마다 다르게(병렬) · k8s 이름 규칙(소문자·숫자·하이픈 · 63자 이하). */
export function podJobName(spaceId: string): string {
  const slug = spaceId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const hash = createHash('sha256').update(spaceId).digest('hex').slice(0, 8);
  return `si-${slug || 'job'}-${hash}`.replace(/-+/g, '-').slice(0, 58);
}

/** k8s 라벨 값 규칙(63자 이하 · 영숫자로 시작·끝 · 가운데 `-_.`) 밖은 정리한다. 비면 undefined. */
export function k8sLabelValue(value: string | undefined): string | undefined {
  const cleaned = (value ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 63).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  return cleaned || undefined;
}

/** `elanous.run` = 사람이 보는 하니스 런(오케스트레이터 · `ELANOUS_RUN_ID`) · 자식 런 id 는 `elanous.child-run`. */
export function podRunLabels(o: { runId?: string; parentRunId?: string }): Record<string, string> {
  const run = k8sLabelValue(o.parentRunId ?? o.runId);
  const child = k8sLabelValue(o.runId);
  return { ...(run ? { 'elanous.run': run } : {}), ...(child ? { 'elanous.child-run': child } : {}) };
}

export function parsePodPredecessor(v: string | undefined): string | number | null {
  const t = v?.trim();
  if (!t) return null;
  if (/^[a-f0-9]{16}$/.test(t)) return t;
  if (/^#?[1-9]\d*$/.test(t)) {
    const n = Number(t.replace(/^#/, ''));
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

export function podPredecessorFor(
  feature: string,
  env: NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>,
  parentGoal?: string,
): string | number | undefined {
  return parsePodPredecessor(env.ELANOUS_POD_AFTER) ?? parsePodPredecessor(AFTER_LINE.exec(feature)?.[1])
    ?? parsePodPredecessor(AFTER_LINE.exec(parentGoal ?? '')?.[1]) ?? undefined;
}

export function goalTouchesPwa(feature: string): boolean {
  return PWA_PATH.test(feature);
}

/** A launch-time warning, not a memory-tier override or a test-command parser. */
export function broadPodTestWarning(goal: string): string | null {
  const broad = /(?:전체\s*(?:시험|테스트)|(?:full|whole|entire|all)\s+(?:test|suite)|(?:전체|모든)\s*(?:test|suite)|\bbun\s+test\s+(?:[\w./-]+\/|[\w./-]+(?<!\.[cm]?[jt]sx?))(?:\s|$)|\bbun\s+test\s*(?:$|[;&|]))/imu.test(goal);
  return broad ? '[pod] 넓은 시험 골 경고: 10-04 W10b 32Gi OOM — 넓은 bun test 한 프로세스가 16GB+ 사용; 바꾼 시험 파일만 지정해 실행하세요.' : null;
}

export function parsePodMemoryTier(v: string | undefined): PodMemoryTier | null {
  const t = v?.trim().toLowerCase();
  return t && (POD_MEMORY_TIERS as readonly string[]).includes(t) ? (t as PodMemoryTier) : null;
}

/** POOL-LITE (10-07): lite tier or docs/research goals prefer small pool members; implementation Jobs prefer standard. */
export function podPlacementKind(tier: PodMemoryTier, declared: DeclaredGoalType | null, requestKind: string | null): PodPlacementKind {
  if (tier === 'lite') return 'lite';
  if (tier !== 'high' && (declared === 'document' || declared === 'research' || requestKind === 'docs')) return 'lite';
  return 'standard';
}

export function parsePodGoalType(value: string | undefined): DeclaredGoalType | null {
  return value === 'implement' || value === 'research' || value === 'document' || value === 'operate' ? value : null;
}

export function memoryGi(v: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(Gi|Mi)$/.exec(v);
  if (!m) return null;
  return m[2] === 'Gi' ? Number(m[1]) : Number(m[1]) / 1024;
}

export function podReviewProvider(
  config: UserConfig,
  env: NodeJS.ProcessEnv,
  spaceId?: string,
  resolve: typeof resolveRoleLlm = resolveRoleLlm,
): string | undefined {
  try {
    return resolve('review', { config, env }).provider;
  } catch (error) {
    if (!(error instanceof NoLlmProviderAvailableError)) throw error;
    debug.log('self-implement.pod', 'review-provider-unresolved', { spaceId, reason: 'no-host-llm-provider' });
    return undefined;
  }
}

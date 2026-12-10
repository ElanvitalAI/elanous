// ELAN-BRAIN-TIERED-ESCALATION · 엘란 v2 두뇌 사다리 — 반사(0 LLM) → 면역 기억(0 LLM) → 소형 → 중형 → apex.
// 사건 구동(주기 폴링 금지): 관측 diff·이상 점수가 문턱을 넘은 사건만 사다리에 오르고, 사건 없는 틱은 두뇌 호출 0.
// 알려진 사건은 기억 B 항체(항원 서명 → 처방)로 LLM 0 회복. 소형의 분류가 불확정이면 중형으로 정확히 1회 승급하고,
// apex는 새 꼴(L6 구조 가설)에만 오른다. 행동마다 비용 영수(cost receipt)를 원장에 남긴다.
// 칸: 0.4.10 ELAN-BRAIN-TIERED-ESCALATION (대표 12-09 09:4x) · done-when 4줄의 정본.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type LadderTier = 'reflex' | 'memory' | 'small' | 'medium' | 'apex';

/** 소형(luna/flash)=분류·요약 · 중형(terra/sonnet)=처방 계획 · apex(sol/opus)=새 꼴·회고만. */
export const LADDER_USD: Readonly<Record<'small' | 'medium' | 'apex', number>> = { small: 0.002, medium: 0.02, apex: 0.2 };

export interface LadderAction { readonly action: string; readonly target: string; readonly why: string }

/** 사건의 항원 서명 — 같은 서명 = 알려진 사건(면역 기억이 처방을 갖고 있다). */
export interface LadderIncident {
  readonly id: string;
  readonly kind: string;
  readonly signature: string;
  readonly anomaly: number;
  readonly diff: string;
}

/** 면역 기억 B 항체: 서명 → 회복 처방(알려진 사건은 여기서 LLM 0으로 회복). */
export type LadderMemory = Readonly<Record<string, readonly LadderAction[]>>;
/** 반사 규칙(코드·0 LLM): 종류가 규칙에 닿으면 즉시 처방. */
export type LadderReflexes = Readonly<Record<string, readonly LadderAction[]>>;

export interface SmallVerdict { readonly novel: boolean; readonly confidence: number; readonly plan: readonly LadderAction[] }
export interface MediumPlan { readonly actions: readonly LadderAction[]; readonly structural: boolean }

/** 공급 경계 — 소형·중형·apex 두뇌 호출. 실구현은 Elanous 층(ACP/네이티브)이고 시뮬은 이 경계만 위조한다. */
export interface LlmEdge {
  small(incident: LadderIncident): Promise<SmallVerdict>;
  medium(incident: LadderIncident, small: SmallVerdict): Promise<MediumPlan>;
  apex(incident: LadderIncident, medium: MediumPlan): Promise<readonly LadderAction[]>;
}

export interface CostReceipt {
  readonly at: string;
  readonly incident: string;
  readonly tier: LadderTier;
  readonly llmCalls: number;
  readonly usd: number;
  readonly outcome: string;
}

export interface LadderResult {
  readonly incident: string;
  readonly tier: LadderTier;
  readonly llmCalls: number;
  readonly actions: readonly LadderAction[];
  readonly escalatedTo: LadderTier | null;
}

export interface LadderDeps {
  readonly reflexes: LadderReflexes;
  readonly memory: LadderMemory;
  readonly llm: LlmEdge | null;
  /** 비용 영수 원장(jsonl) — null이면 기록하지 않는다(순수 계산 재사용). */
  readonly receiptPath: string | null;
  /** 소형 확신도가 이 값 미달이면 중형으로 정확히 1회 승급한다. */
  readonly smallConfidenceMin: number;
}

function record(deps: LadderDeps, receipt: CostReceipt): void {
  if (!deps.receiptPath) return;
  mkdirSync(dirname(deps.receiptPath), { recursive: true });
  appendFileSync(deps.receiptPath, `${JSON.stringify(receipt)}\n`);
}

/** 사다리 한 사건 처리 — 반사 → 기억 → 소형 → (불확정이면 1회) 중형 → (새 꼴이면) apex. */
export async function runLadder(incident: LadderIncident, deps: LadderDeps): Promise<LadderResult> {
  const reflex = deps.reflexes[incident.kind];
  if (reflex) {
    record(deps, { at: new Date().toISOString(), incident: incident.id, tier: 'reflex', llmCalls: 0, usd: 0, outcome: 'reflex-rule' });
    return { incident: incident.id, tier: 'reflex', llmCalls: 0, actions: reflex, escalatedTo: null };
  }
  const antibody = deps.memory[incident.signature];
  if (antibody) {
    record(deps, { at: new Date().toISOString(), incident: incident.id, tier: 'memory', llmCalls: 0, usd: 0, outcome: 'memory-antibody' });
    return { incident: incident.id, tier: 'memory', llmCalls: 0, actions: antibody, escalatedTo: null };
  }
  if (!deps.llm) return { incident: incident.id, tier: 'memory', llmCalls: 0, actions: [], escalatedTo: null };
  const small = await deps.llm.small(incident);
  record(deps, { at: new Date().toISOString(), incident: incident.id, tier: 'small', llmCalls: 1, usd: LADDER_USD.small, outcome: `confidence ${small.confidence}` });
  if (small.confidence >= deps.smallConfidenceMin) {
    return { incident: incident.id, tier: 'small', llmCalls: 1, actions: small.plan, escalatedTo: null };
  }
  const medium = await deps.llm.medium(incident, small);
  record(deps, { at: new Date().toISOString(), incident: incident.id, tier: 'medium', llmCalls: 1, usd: LADDER_USD.medium, outcome: medium.structural ? 'structural' : 'plan' });
  if (!medium.structural) {
    return { incident: incident.id, tier: 'medium', llmCalls: 2, actions: medium.actions, escalatedTo: 'medium' };
  }
  const apex = await deps.llm.apex(incident, medium);
  record(deps, { at: new Date().toISOString(), incident: incident.id, tier: 'apex', llmCalls: 1, usd: LADDER_USD.apex, outcome: 'new-shape' });
  return { incident: incident.id, tier: 'apex', llmCalls: 3, actions: apex, escalatedTo: 'apex' };
}

/** 사건 구동 틱 — 사건 없으면 두뇌 호출 0(주기 폴링 금지). 여러 항원을 한 번에 묶어 처리한다. */
export async function ladderTick(incidents: readonly LadderIncident[], deps: LadderDeps): Promise<readonly LadderResult[]> {
  const results: LadderResult[] = [];
  for (const incident of incidents) results.push(await runLadder(incident, deps));
  return results;
}

import type { GraphTemplateSpec } from '../self-implement/graph-yaml.js';

/** GRAPH-CAP-ENFORCE — 층 RFC(2026-10-18) §1 의 구조 변경 상한 사다리를 lower·실행에서 집행한다.
 *  L0 고정 · L1 선언된 변형 선택 · L2 소유 영역 안 재배선(growth 부착) · L3 재계획.
 *  `effectiveCap = min(부모 남은 상한, 선언)` — 높게 선언한 자식을 거부하지 않고 유효 상한을 낮춘다.
 *  v1 그래프(v2 선언 없음)는 이 칸에서 해석하지 않는다: cap 표지는 보존된 비실행 표지로 남는다.
 *  러너는 이 옆 파일만 부른다(SYNTHESIS-two-layer-graph-v2 §1 «4천 줄 seam» 경계). */
export type CapLevel = 0 | 1 | 2 | 3;

export function parseCapLevel(value: string): CapLevel | undefined {
  const match = /^L([0-3])$/.exec(value.trim());
  return match ? (Number(match[1]) as CapLevel) : undefined;
}

export interface GraphRunCap { readonly declared?: string; readonly effective: CapLevel }

/** 선언 cap → 유효 상한. 선언이 없으면 층 기본값(flow L2 · unit L0, SYNTHESIS §1 #3).
 *  v1 그래프는 선언 자체가 없으므로 undefined — 집행하지 않고 기존 동작을 유지한다. */
export function graphRunCap(graph: GraphTemplateSpec, inherited?: CapLevel): GraphRunCap | undefined {
  if (inherited !== undefined && ![0, 1, 2, 3].includes(inherited)) throw new Error('invalid inherited graph cap');
  if (!graph.v2) return inherited === undefined ? undefined : { effective: inherited };
  const declared = graph.v2.cap;
  const parsed = declared === undefined ? undefined : parseCapLevel(declared);
  if (declared !== undefined && parsed === undefined) throw new Error('invalid graph cap');
  const own = parsed ?? (graph.v2.layer === 'flow' ? 2 : 0);
  return { ...(declared === undefined ? {} : { declared }), effective: Math.min(own, inherited ?? 3) as CapLevel };
}

/** 노드 유효 상한 = min(런 상한, 노드 선언). 노드 미선언이면 런 상한을 그대로 쓴다. */
export function nodeEffectiveCap(graph: GraphTemplateSpec, runCap: GraphRunCap | undefined, nodeId: string): CapLevel | undefined {
  if (!runCap) return undefined;
  const declared = graph.nodes.find((node) => node.nodeId === nodeId)?.cap;
  const parsed = declared === undefined ? undefined : parseCapLevel(String(declared));
  if (declared !== undefined && parsed === undefined) throw new Error(`invalid cap for node ${nodeId}`);
  return parsed === undefined ? runCap.effective : (Math.min(runCap.effective, parsed) as CapLevel);
}

/** 구조 변경 종류의 요구 상한 — 변형 전환은 L1 선택, growth 부착은 L2 영역 재배선, 재계획·새 판은 L3. */
export const CAP_REQUIREMENT: Readonly<{ variantSelection: CapLevel; structureAppend: CapLevel; replan: CapLevel }> =
  { variantSelection: 1, structureAppend: 2, replan: 3 };

export function capChangeAllowed(effective: CapLevel | undefined, required: CapLevel): boolean {
  return effective === undefined ? true : effective >= required;
}

export function capRefusalReason(change: 'variant' | 'growth', required: CapLevel, effective: CapLevel): string {
  return `cap L${effective} forbids ${change === 'variant' ? 'variant selection' : 'structural growth'} (L${required} required)`;
}

// CANVAS-ALTERNATIVES (0.4.12 · WORKFLOW-CANVAS §7) — side-by-side cards for the author's N drafts (no DOM).
// Each card: label · node count · estimated cost · the five check rows · enabled / disabled with its reason.
// Picking sends one label to the server (pickAlternative) — the other drafts are never sent back to be stored.
import type { AlternativeSetView as AlternativeSet, DraftAlternative } from '../../../../../src/graph-v2/author/alternatives-types';
// the verdict alone — ./ab.ts is a node runner (PWA-SIMKIT-AB-TYPE-LEAK)
import type { SimKitAbVerdict } from '../../../../../src/ux-sim/simkit/ab-verdict';

export const FIVE_CHECKS = ['schema', 'lint', 'cap', 'scope', 'dryRun'] as const;
export type FiveCheck = (typeof FIVE_CHECKS)[number];

export interface AlternativeCard {
  readonly label: string;
  readonly nodeCount: number;
  /** «걸음 ≤ s · 두뇌 호출 ≤ b» — upper bounds from the draft (no price, no model id) · unit calls = «b+ (유닛 n개 안은 모름)». */
  readonly costLine: string;
  readonly checks: readonly { readonly name: FiveCheck; readonly pass: boolean; readonly reason?: string }[];
  readonly enabled: boolean;
  readonly disabledReason?: string;
  readonly diffLine: string;
}

export function alternativeCards(set: AlternativeSet): AlternativeCard[] {
  return set.alternatives.map((alt) => {
    const { added, removed, changed } = alt.result.diff;
    return {
      label: alt.label,
      nodeCount: alt.nodeCount,
      costLine: !alt.cost ? '비용 추정 불가'
        : alt.cost.unitCalls > 0 ? `걸음 ≤ ${alt.cost.steps} · 두뇌 호출 ${alt.cost.brainCalls}+ (유닛 ${alt.cost.unitCalls}개 안은 모름)`
        : `걸음 ≤ ${alt.cost.steps} · 두뇌 호출 ≤ ${alt.cost.brainCalls}`,
      checks: FIVE_CHECKS.map((name) => ({ name, pass: alt.result.checks[name].pass, ...(alt.result.checks[name].reason ? { reason: alt.result.checks[name].reason } : {}) })),
      enabled: alt.enabled,
      ...(alt.disabledReason ? { disabledReason: alt.disabledReason } : {}),
      diffLine: `+${added.length} −${removed.length} ~${changed.length}`,
    };
  });
}

/** The pick request body — one label, nothing else (the unpicked drafts stay in memory and are dropped). */
export function pickRequest(cards: readonly AlternativeCard[], label: string): { label: string } {
  const card = cards.find((c) => c.label === label);
  if (!card) throw new Error(`대안 ${label} 이 없습니다`);
  if (!card.enabled) throw new Error(`대안 ${label} 은 고를 수 없습니다 — ${card.disabledReason ?? '검증 실패'}`);
  return { label };
}

/** One comparison, not one badge per draft. Failed measurements must not block selection. */
export function designComparisonCard<T>(drafts: readonly DraftAlternative<T>[], measurement: { readonly verdict: SimKitAbVerdict } | null) {
  return {
    alternatives: drafts,
    badge: !measurement || measurement.verdict === 'error' ? '미측정' : measurement.verdict,
    pick: (label: string) => pickDesignAlternative(drafts, label),
  };
}

export function pickDesignAlternative<T>(drafts: readonly DraftAlternative<T>[], label: string): T {
  const matches = drafts.filter((draft) => draft.label === label);
  if (matches.length !== 1) throw new Error(`대안 ${label} 을 고를 수 없습니다`);
  return matches[0]!.design;
}

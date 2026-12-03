// ── Anthropic (Claude) model catalog — Wave 3 (2026-05-04) ──
//
// Mirrors src/codex/models.ts pattern. Curated subset of the
// Anthropic roster monad-agent tracks for the wizard / picker.
// Source-of-truth: anthropic.com/pricing + docs.anthropic.com/en/docs/about-claude/models
// (cross-referenced 2026-05-04).
//
// Refresh cadence: re-run omni-crawl when Anthropic ships a new
// flagship / mini / haiku release.

import { catalogFamily, catalogModelId, type CatalogBrainGrade } from '../kit/resource-facts/llm-catalog.js';

export type ClaudeModelTier = 'flagship' | 'balanced' | 'cheap' | 'legacy';

export interface ClaudeModel {
  id: string;
  /** Human-friendly label for the picker. */
  label: string;
  tier: ClaudeModelTier;
  /** One-line elevator pitch. */
  description: string;
  /** Context window (tokens). null when not publicly specified. */
  contextWindow: number | null;
  /** Approximate pricing in USD per M input / M output tokens.
   *  Cache read / write rates included when supported.
   *  Informational only; actual billing comes from Anthropic. */
  pricingUsd: {
    inputPerM: number;
    outputPerM: number;
    cacheReadPerM?: number;
    cacheWritePerM?: number;
  } | null;
  /** True when this model supports extended thinking
   *  (claude-3.7+ / claude-4 family). Wired into
   *  modelSupportsReasoning('anthropic', model). */
  supportsThinking: boolean;
  /** Shown as the default pick in the wizard when true. Exactly one
   *  model should be marked recommended at any time. */
  recommended?: boolean;
}

/** Curated Claude models for the 1-point setup picker. Ordering
 *  reflects the UI: recommended first, then by descending tier.
 *  LLM-CATALOG-ONE (CEO 12-03 05:5x «LLM 하드코딩 제거» · «haiku 최신 5.5 · opus 5.5»): the rows come from
 *  graphs/policies/llm/catalog.yaml (family claude) — id · label · context · price · thinking · status. The recommended model is the
 *  catalog's defaults `claude.flagship`. A new Claude release = one catalog edit; this file holds no model id. */
const TIER_OF: Readonly<Record<CatalogBrainGrade, ClaudeModelTier>> = { apex: 'flagship', high: 'balanced', base: 'cheap', none: 'legacy' };
const DESCRIPTION: Readonly<Record<ClaudeModelTier, string>> = {
  flagship: 'Top reasoning and agentic coding. Pick when quality matters.',
  balanced: 'Balanced reasoning and cost for everyday coding.',
  cheap: 'Fast and cheap. For high-throughput or latency-sensitive flows.',
  legacy: 'Earlier model. Kept for existing settings and cost records.',
};
const TIER_ORDER: readonly ClaudeModelTier[] = ['flagship', 'balanced', 'cheap', 'legacy'];
function claudeModelsFromCatalog(): ClaudeModel[] {
  const recommendedId = catalogModelId('claude.flagship');
  const rows = catalogFamily('claude').map((m): ClaudeModel => {
    const tier = m.status === 'retired' ? 'legacy' : TIER_OF[m.brainGrade];
    return {
      id: m.id,
      label: m.status === 'retired' ? `${m.label} (legacy)` : m.label,
      tier,
      description: DESCRIPTION[tier],
      contextWindow: m.context,
      pricingUsd: m.price ? {
        inputPerM: m.price.input, outputPerM: m.price.output,
        ...(m.price.cached_input !== undefined ? { cacheReadPerM: m.price.cached_input } : {}),
        ...(m.price.cache_write !== undefined ? { cacheWritePerM: m.price.cache_write } : {}),
      } : null,
      supportsThinking: m.thinking,
      ...(m.id === recommendedId ? { recommended: true } : {}),
    };
  });
  return rows.sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended) || TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier));
}
export const CLAUDE_MODELS: ClaudeModel[] = claudeModelsFromCatalog();

export function defaultClaudeModel(): ClaudeModel {
  return CLAUDE_MODELS.find(m => m.recommended) ?? CLAUDE_MODELS[0]!;
}

export function findClaudeModel(id: string): ClaudeModel | undefined {
  return CLAUDE_MODELS.find(m => m.id === id);
}

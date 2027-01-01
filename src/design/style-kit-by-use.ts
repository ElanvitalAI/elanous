// STYLE-KIT-BY-USE — the shared, workspace-local choices read by Design and Atelier.
// A use selects the complete starting style; content entry must not require a second style form.
export type StyleKitUse = 'newsletter' | 'thumbnail';

export interface UseStyleKit {
  readonly use: StyleKitUse;
  readonly tokens: Readonly<Record<string, string>>;
}

const KITS: Readonly<Record<StyleKitUse, UseStyleKit>> = {
  newsletter: {
    use: 'newsletter',
    tokens: {
      '--accent': '#365cff',
      '--bg': '#f4f1ea',
      '--highlight': '#d95d39',
      '--font-display': 'Georgia, serif',
      '--font-body': 'Inter, sans-serif',
    },
  },
  thumbnail: {
    use: 'thumbnail',
    tokens: {
      '--accent': '#ff5a36',
      '--bg': '#101114',
      '--highlight': '#ffd166',
      '--font-display': 'Inter, sans-serif',
      '--font-body': 'Inter, sans-serif',
    },
  },
};

export const STYLE_KIT_USES: readonly StyleKitUse[] = ['newsletter', 'thumbnail'];

export function styleKitForUse(use: StyleKitUse): UseStyleKit {
  return KITS[use];
}

export function isStyleKitUse(value: unknown): value is StyleKitUse {
  return typeof value === 'string' && STYLE_KIT_USES.includes(value as StyleKitUse);
}

export function styleTokensForUse(use: StyleKitUse): Readonly<Record<string, string>> {
  return styleKitForUse(use).tokens;
}

export function applyStyleKitToTokens(use: StyleKitUse, tokens: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return { ...tokens, ...styleTokensForUse(use) };
}

export type StyleKitRunKind = 'board' | 'image' | 'panel' | 'video';

export interface StyleKitCostEstimate {
  readonly estimatedCostUsd: number;
  readonly currency: 'USD';
  readonly label: string;
  readonly use?: StyleKitUse;
  readonly kind: StyleKitRunKind;
}

export type StyleKitPaidRunGate =
  | { readonly allowed: true; readonly estimate: StyleKitCostEstimate; readonly limitUsd: number | null }
  | {
      readonly allowed: false;
      readonly reason: 'cost-approval-required' | 'invalid-cost-limit' | 'cost-unavailable';
      readonly estimate: StyleKitCostEstimate | null;
      readonly limitUsd: number | null;
      readonly message: string;
    };

export class CostApprovalRequiredError extends Error {
  readonly status = 402;
  readonly reason: 'cost-approval-required' | 'invalid-cost-limit' | 'cost-unavailable';
  readonly estimate: StyleKitCostEstimate | null;
  readonly limitUsd: number | null;

  constructor(gate: Extract<StyleKitPaidRunGate, { allowed: false }>) {
    super(gate.message);
    this.name = 'CostApprovalRequiredError';
    this.reason = gate.reason;
    this.estimate = gate.estimate;
    this.limitUsd = gate.limitUsd;
  }
}

const DEFAULT_UNIT_COST_USD: Readonly<Record<StyleKitRunKind, number>> = {
  board: 0.02,
  image: 0.04,
  panel: 0.04,
  video: 0.15,
};

const USE_UNIT_COST_USD: Readonly<Record<StyleKitUse, number>> = {
  newsletter: 0.02,
  thumbnail: 0.04,
};

function formatUsd(usd: number): string {
  return usd > 0 && usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

/** Estimate the cost of a paid run before it starts. Invalid inputs return null (never free). */
export function estimateStyleKitRunCost(input: {
  use?: StyleKitUse;
  kind?: StyleKitRunKind;
  variants?: number;
  unitCostUsd?: number;
}): StyleKitCostEstimate | null {
  const kind = input.kind ?? 'board';
  const variants = input.variants ?? 1;
  if (!Number.isInteger(variants) || variants < 1) return null;
  const baseUnit = input.unitCostUsd !== undefined
    ? input.unitCostUsd
    : (input.use && kind === 'board' ? USE_UNIT_COST_USD[input.use] : DEFAULT_UNIT_COST_USD[kind]);
  if (typeof baseUnit !== 'number' || !Number.isFinite(baseUnit) || baseUnit < 0) return null;
  const estimatedCostUsd = Number((baseUnit * variants).toFixed(4));
  return {
    estimatedCostUsd,
    currency: 'USD',
    label: `Estimated cost: ${formatUsd(estimatedCostUsd)}`,
    ...(input.use ? { use: input.use } : {}),
    kind,
  };
}

/** Gate a paid run against a configured USD limit; runs above the limit stop and ask for explicit approval. */
export function checkStyleKitPaidRun(input: {
  use?: StyleKitUse;
  kind?: StyleKitRunKind;
  variants?: number;
  unitCostUsd?: number;
  limitUsd?: number;
  approved?: boolean;
}): StyleKitPaidRunGate {
  const estimate = estimateStyleKitRunCost(input);
  if (!estimate) {
    return {
      allowed: false,
      reason: 'cost-unavailable',
      estimate: null,
      limitUsd: null,
      message: 'Estimated cost is unavailable; paid run stopped.',
    };
  }
  if (input.limitUsd !== undefined) {
    if (typeof input.limitUsd !== 'number' || !Number.isFinite(input.limitUsd) || input.limitUsd < 0) {
      return {
        allowed: false,
        reason: 'invalid-cost-limit',
        estimate,
        limitUsd: null,
        message: 'Configured cost limit is invalid; paid run stopped.',
      };
    }
    if (estimate.estimatedCostUsd > input.limitUsd && input.approved !== true) {
      return {
        allowed: false,
        reason: 'cost-approval-required',
        estimate,
        limitUsd: input.limitUsd,
        message: `Estimated cost (${formatUsd(estimate.estimatedCostUsd)}) exceeds limit (${formatUsd(input.limitUsd)}). Approve paid run to continue?`,
      };
    }
  }
  return {
    allowed: true,
    estimate,
    limitUsd: input.limitUsd ?? null,
  };
}

export type RunOutcome = 'completed' | 'merged' | 'abandoned' | 'budget-exhausted';

/** Canonical rework-budget verdicts. ReworkBudgetVerdict is derived from this array so a new literal cannot exist only on the type. */
export const REWORK_BUDGET_VERDICTS = ['EXTEND', 'SUFFICIENT', 'UNCONVERGEABLE', 'CONTRACT-CONFLICT'] as const;
export type ReworkBudgetVerdict = (typeof REWORK_BUDGET_VERDICTS)[number];

/** Receipt required before a live run outcome may claim done-when completion. */
export interface LiveDoneWhenReceipt {
  /** Only `'real-host'` satisfies a live outcome; `'simulation'`, `'synthetic'`, and `'test-universe'` fail closed. */
  readonly hostKind: 'real-host' | 'simulation' | 'synthetic' | 'test-universe' | string;
  /** Non-empty execution host identifier for `'real-host'` verification. */
  readonly host?: string;
  /** Human hint/intervention count during the run; live done-when requires exact `0`. */
  readonly hints: number;
  /** PR head commit SHA attested by the receipt. */
  readonly prHead: string;
  /** Expected PR head commit SHA for the PR under verification. */
  readonly expectedPrHead: string;
  /** Whether the done-when check itself passed. */
  readonly doneWhenPassed: boolean;
  /** Explicit flag emitted by simulation or dry-run harnesses. */
  readonly simulationOnly?: boolean;
}

export type LiveDoneWhenRejection =
  | 'missing-live-receipt'
  | 'simulation-only-receipt'
  | 'non-real-host'
  | 'missing-real-host'
  | 'non-zero-hints'
  | 'invalid-pr-head'
  | 'pr-head-mismatch'
  | 'done-when-not-passed';

export type LiveDoneWhenVerification =
  | { readonly ok: true; readonly host: string; readonly prHead: string; readonly hints: 0 }
  | { readonly ok: false; readonly reasons: readonly LiveDoneWhenRejection[] };

export type RunOutcomeInput =
  | { readonly termination: 'completed'; readonly liveDoneWhenReceipt?: LiveDoneWhenReceipt; readonly requireLiveDoneWhen?: boolean }
  | { readonly termination: 'supervisor-abandoned'; readonly verdict: 'UNCONVERGEABLE'; readonly applied: true; readonly merged?: boolean }
  | { readonly termination: 'abandoned' }
  | { readonly termination: 'budget-exhausted'; readonly lastVerdict?: ReworkBudgetVerdict };

export type RunOutcomeResolution =
  | { readonly outcome: 'completed'; readonly verifiedLiveDoneWhen?: true }
  | { readonly outcome: 'merged' }
  | { readonly outcome: 'abandoned'; readonly rejectionReasons?: readonly LiveDoneWhenRejection[] }
  | { readonly outcome: 'budget-exhausted'; readonly supervisorWantedContinue?: true };

const SIMULATION_HOST_KINDS = new Set(['simulation', 'synthetic', 'test-universe']);
const HEX_SHA_RE = /^[0-9a-f]{7,40}$/u;

function prHeadsMatch(actualHex: string, expectedHex: string): boolean {
  if (actualHex === expectedHex) return true;
  if (actualHex.length >= 12 && expectedHex.length >= 12) {
    return actualHex.startsWith(expectedHex) || expectedHex.startsWith(actualHex);
  }
  return false;
}

/** Verifies that a receipt was produced on a real host, with zero hints, matching PR head, and a passing done-when check. */
export function verifyLiveDoneWhenReceipt(receipt?: LiveDoneWhenReceipt | null): LiveDoneWhenVerification {
  if (!receipt) return { ok: false, reasons: ['missing-live-receipt'] };

  const reasons: LiveDoneWhenRejection[] = [];
  if (receipt.simulationOnly === true || SIMULATION_HOST_KINDS.has(receipt.hostKind)) {
    reasons.push('simulation-only-receipt');
  } else if (receipt.hostKind !== 'real-host') {
    reasons.push('non-real-host');
  }

  const host = typeof receipt.host === 'string' ? receipt.host.trim() : '';
  if (!host) reasons.push('missing-real-host');

  if (typeof receipt.hints !== 'number' || !Number.isSafeInteger(receipt.hints) || receipt.hints !== 0) {
    reasons.push('non-zero-hints');
  }

  const prHead = typeof receipt.prHead === 'string' ? receipt.prHead.trim().toLowerCase() : '';
  const expectedPrHead = typeof receipt.expectedPrHead === 'string' ? receipt.expectedPrHead.trim().toLowerCase() : '';
  if (!HEX_SHA_RE.test(prHead) || !HEX_SHA_RE.test(expectedPrHead)) {
    reasons.push('invalid-pr-head');
  } else if (!prHeadsMatch(prHead, expectedPrHead)) {
    reasons.push('pr-head-mismatch');
  }

  if (receipt.doneWhenPassed !== true) {
    reasons.push('done-when-not-passed');
  }

  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true, host, prHead, hints: 0 };
}

/** Enforces live done-when receipt requirements strictly when resolving a live completion outcome. */
export function resolveLiveDoneWhenOutcome(receipt?: LiveDoneWhenReceipt | null): RunOutcomeResolution {
  return resolveRunOutcome({
    termination: 'completed',
    requireLiveDoneWhen: true,
    ...(receipt ? { liveDoneWhenReceipt: receipt } : {}),
  });
}

/** Resolves the run's terminal disposition from structured loop state, never diagnostic text. */
export function resolveRunOutcome(input: RunOutcomeInput): RunOutcomeResolution {
  switch (input.termination) {
    case 'completed':
      if (input.requireLiveDoneWhen || input.liveDoneWhenReceipt !== undefined) {
        const check = verifyLiveDoneWhenReceipt(input.liveDoneWhenReceipt);
        if (!check.ok) return { outcome: 'abandoned', rejectionReasons: check.reasons };
        return { outcome: 'completed', verifiedLiveDoneWhen: true };
      }
      return { outcome: 'completed' };
    case 'supervisor-abandoned':
      return input.merged ? { outcome: 'merged' } : { outcome: 'abandoned' };
    case 'abandoned':
      return { outcome: 'abandoned' };
    case 'budget-exhausted':
      return input.lastVerdict === 'EXTEND'
        ? { outcome: 'budget-exhausted', supervisorWantedContinue: true }
        : { outcome: 'budget-exhausted' };
  }
}

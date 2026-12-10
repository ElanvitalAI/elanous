import { readJourneyEdge, recordJourneyEdge } from '../self-dev/graph-journey-route.js';
import { debug } from '../debug/log.js';
import { loadNoSpinPolicy } from '../land-graph/no-spin/policy.js';

/** Observed `pr land` refusal reasons. Classification never retries a landing. */
export type PrLandRefusal = 'draft' | 'head-branch' | 'not-ancestor' | 'review-missing'
  | 'gate-host-busy' | 'gate-merge-conflict' | 'gate-touch-clean' | 'typecheck-drift'
  | 'pr-base-unreadable' | 'public-export-leak' | 'other';

export type PrLandRefusalClass = Exclude<PrLandRefusal, 'other'> | 'baseline-debt' | 'other';

export interface PrLandRefusalVerdict {
  readonly class: PrLandRefusalClass;
  readonly label: PrLandRefusal;
  readonly next: string;
  readonly owner: string;
  readonly prFault: boolean;
}

export type PrLandTypecheckDrift = 'drift' | 'drift-unmeasured' | 'drift-unrelated';
export type PrLandRefusalContext = { isDraft?: boolean; typecheckDrift?: PrLandTypecheckDrift };
export type PrLandRefusalResolveContext = PrLandRefusalContext & { refusalClass?: string };

const NEXT_BY_LABEL: Readonly<Record<PrLandRefusal, { readonly next: string; readonly owner: string; readonly prFault: boolean }>> = {
  'draft': { next: 'mark PR ready for review before landing', owner: 'author', prFault: true },
  'head-branch': { next: 'checkout PR head branch matching local HEAD', owner: 'author', prFault: true },
  'not-ancestor': { next: 'fetch and merge main into PR branch', owner: 'author', prFault: true },
  'review-missing': { next: 'request review on the pinned PR head', owner: 'reviewer', prFault: false },
  'gate-host-busy': { next: 'wait for a free gate host and retry admission', owner: 'landing-operator', prFault: false },
  'gate-merge-conflict': { next: 'merge main and resolve merge conflicts', owner: 'author', prFault: true },
  'gate-touch-clean': { next: 'fix touch-clean tsc diagnostics in changed files', owner: 'author', prFault: true },
  'typecheck-drift': { next: 'merge main and resolve typecheck drift', owner: 'author', prFault: true },
  'pr-base-unreadable': { next: 're-verify PR base branch against main', owner: 'landing-operator', prFault: false },
  'public-export-leak': { next: 'remove private markers from changed public-export files', owner: 'author', prFault: true },
  'other': { next: 'inspect refusal detail and re-run pr land after clearing blocker', owner: 'landing-operator', prFault: false },
};

function isBaselineFailingFocused(message: string, context: PrLandRefusalResolveContext): boolean {
  if (context.refusalClass === 'baseline-failing-focused') return true;
  if (/\bbaseline-failing-focused\b/i.test(message)) return true;
  if (/baseline failure-name diff|baseline-name-diff/i.test(message)) return true;
  return /STOP focused\b[^\n]*[1-9]\d*\s*fail/i.test(message);
}

function baselineDebtOwner(): string {
  try { return loadNoSpinPolicy().baselineDebt.owner; } catch { return 'baseline-debt-owner'; }
}

/** Live repair is allowed only for a measured drift verdict and a bounded launch plan. */
export function mayLaunchPrLandDriftRepair(input: {
  mode: 'off' | 'shadow' | 'live';
  verdict: PrLandTypecheckDrift;
  action: 'launch' | 'escalate' | 'skip';
}): boolean {
  return input.mode === 'live' && input.verdict === 'drift' && input.action === 'launch';
}

export function classifyPrLandRefusal(message: string, context: PrLandRefusalContext = {}): PrLandRefusal {
  if (context.isDraft === true && message.startsWith('✗ expected-head: PR OPEN non-draft')) return 'draft';
  if (message.startsWith('✗ branch: PR head branch와 현재 브랜치가 다릅니다.')) return 'head-branch';
  if (message.startsWith('✗ ancestor-auto: ancestor-auto-not-ancestor:')) return 'not-ancestor';
  if (/^✗ (?:ancestor-auto|overlap-evidence): (?:review-missing|review-not-reviewed|review-error|review-no-result|review-unreadable|review-pr-mismatch|review-head-mismatch|review-path-not-for-this-pr-head|review-verdict-null|review-must-fix-unknown)(?:\b|$)/.test(message)) return 'review-missing';
  if (message.startsWith('✗ heavy-remote: PR base=unreadable ≠ main')) return 'pr-base-unreadable';
  if (/^✗ heavy-remote: (?:원격|병합 직전 원격|[a-z][a-z0-9-]*) 게이트 gate-host-busy(?:\b|\s|$)/.test(message)) return 'gate-host-busy';
  if (message.startsWith('✗ heavy-remote: 원격 게이트 gate-rc-1 · remote: stdout: CONFLICT (content): Merge conflict')) return 'gate-merge-conflict';
  if (message.startsWith('✗ heavy-remote: 원격 게이트 gate-rc-1 · remote: stderr: 건드린 src/scripts 파일과 baseline 밖 test 파일은 tsc 클린이어야 합니다(touch-clean).')) return 'gate-touch-clean';
  const remoteTypecheckFailure = /^✗ heavy-remote: .*게이트 .* · remote:/.test(message)
    && (() => {
      const statuses = [...message.matchAll(/\[(?:typecheck|tsc)\]\s*(PASS|FAIL)\b/gi)].map((match) => match[1]!.toUpperCase());
      if (statuses.length > 0) return statuses.at(-1) === 'FAIL';
      if (/\b(?:typecheck|tsc)\s+passed\b/i.test(message)) return false;
      return /(?:typecheck|\btsc\b)[^\n]*(?:\bFAIL\b|\bfailed\b|\berror\b|\bintroduced\b)/i.test(message);
    })();
  const localTypecheckFailure = message === '✗ typecheck: scripts/ci-typecheck-changed.ts blocked pr land.';
  if (context.typecheckDrift === 'drift' && (remoteTypecheckFailure || localTypecheckFailure)) return 'typecheck-drift';
  if (message.startsWith('✗ public-export-leak: 바뀐 파일')) return 'public-export-leak';
  return 'other';
}

/** Resolve full refusal verdict (class + guaranteed non-empty next action + PR fault attribution). */
export function resolvePrLandRefusal(message: string, context: PrLandRefusalResolveContext = {}): PrLandRefusalVerdict {
  const label = classifyPrLandRefusal(message, context);
  if (label === 'other' && isBaselineFailingFocused(message, context)) {
    return {
      class: 'baseline-debt',
      label,
      next: 'record baseline-debt against baseline owner and avoid counting against PR fault',
      owner: baselineDebtOwner(),
      prFault: false,
    };
  }
  const entry = NEXT_BY_LABEL[label];
  return { class: label, label, next: entry.next, owner: entry.owner, prFault: entry.prFault };
}

/** Direct landing failures are observed only when today's refusal shape is recognized. */
export function observeDirectPrLandRefusal(message: string, context: PrLandRefusalContext = {}): void {
  const resolved = resolvePrLandRefusal(message, context);
  if (resolved.class === 'other') return;
  observePrLandRefusal(message, context);
}

/** Read the declared recovery edge and observe the refusal. No recovery command runs here. */
export function observePrLandRefusal(message: string, context: PrLandRefusalContext = {}): void {
  try {
    const resolved = resolvePrLandRefusal(message, context);
    const route = readJourneyEdge('merge', resolved.label);
    if (route.to !== null) {
      recordJourneyEdge(route, route.to, 'pr-land-refused; recovery-execution=none', {
        refusalClass: resolved.class,
        next: resolved.next,
        owner: resolved.owner,
        prFault: resolved.prFault,
      });
    } else {
      debug.log('self-implement', 'graph-edge-unresolved', {
        from: 'merge',
        label: resolved.label,
        refusalClass: resolved.class,
        next: resolved.next,
        reason: 'pr-land-refused; recovery-execution=none',
      });
    }
  } catch { /* An observation failure must never change the landing refusal. */ }
}

import { composeReviewMix, loadLlmPack } from '../kit/resource-facts/llm-pack.js';
import { decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, reviewerModel, type ReviewDecision, type Reviewer, type ReviewMixPolicy } from '../kit/review-mix/index.js';
import { accountHome, loadClaudeHandsPolicy } from '../kit/claude-hands/index.js';

export const REVIEW_BRAIN_ENV = 'ELANOUS_REVIEW_BRAIN';
/** The Claude account a placed claude-acp review runs on (its own login · set only while the review runs). */
export const CLAUDE_ACCOUNT_PIN_ENV = 'ELANOUS_REVIEW_CLAUDE_ACCOUNT';

export interface ReviewBrainRequest {
  readonly reviewer: Reviewer;
  readonly decision: ReviewDecision;
}

export interface PlacedReviewBrain {
  readonly reviewer: Reviewer;
  readonly account: string;
  readonly fallback?: string;
  readonly expectedHead?: string;
  readonly decision?: Pick<ReviewDecision, 'primary' | 'fingerprint'>;
}

export function placedReviewBrain(env: NodeJS.ProcessEnv): PlacedReviewBrain | undefined {
  if (!env[REVIEW_BRAIN_ENV]) return undefined;
  const value = JSON.parse(env[REVIEW_BRAIN_ENV]) as PlacedReviewBrain;
  if (!['terra', 'claude-acp', 'gemini-acp', 'grok'].includes(value.reviewer) || !/^[\w.-]+$/u.test(value.account)) {
    throw new Error('invalid placed review brain');
  }
  return value;
}

/** REVIEW-CAP-ZERO-1209 (12-09 20:4x P0 · review-loop started 4 gemini-acp reviews a tick — terra on a failure streak, claude-acp
 *  out of accounts — and every one ended «terra: mshq: review cap 0 …»: `self review --acp --acp-backend agy --acp-model …` was
 *  re-decided by PR number to terra/claude-acp, so the fallback the loop assigned never ran). The reviewer the caller's flags name
 *  (`--acp --acp-backend <b>` [+ `--acp-model`] · or `--model <the reviewer's model>`) — null = no explicit choice or no single
 *  match (the mix decides as before). Pure over the policy and its model table. */
export function explicitReviewerOf(opts: { model?: string; acp?: boolean; acpModel?: string; acpBackend?: string },
  policy: Pick<ReviewMixPolicy, 'reviewers'>, modelOf: (r: Reviewer) => string | null): Reviewer | null {
  const all = Object.keys(policy.reviewers) as Reviewer[];
  const backend = opts.acpBackend?.trim().toLowerCase();
  const acpModel = opts.acpModel?.trim();
  const model = opts.model?.trim();
  const one = (xs: readonly Reviewer[]): Reviewer | null => xs.length === 1 ? xs[0]! : null;
  if (opts.acp && backend) {
    const onBackend = all.filter(r => policy.reviewers[r].acpBackend?.toLowerCase() === backend);
    const byModel = acpModel ? onBackend.filter(r => modelOf(r) === acpModel) : [];
    return one(byModel) ?? one(onBackend);
  }
  if (model) return one(all.filter(r => modelOf(r) === model));
  return null;
}

/** The mix orders reviewers. The brain door resolves accounts on the execution hosts. */
export function reviewBrainRequest(pr: number, opts: { model?: string; acp?: boolean; acpModel?: string; acpBackend?: string },
  env: NodeJS.ProcessEnv): { brain?: ReviewBrainRequest; refusal?: string } {
  const model = opts.model?.trim();
  const envModel = env.ELANOUS_PR_REVIEW_MODEL?.trim();
  if ([model || (!opts.acp ? envModel : undefined), opts.acpModel].some(id => id && /(?:^|[/:])(?:glm(?:[-\d.]|$)|z-ai\/glm(?:[-\d.]|$))/iu.test(id))) {
    return { refusal: 'GLM review is forbidden' };
  }
  const pack = loadLlmPack();
  if (!pack.raw) throw new Error(`llm policy pack: ${pack.errors.join(' · ')}`);
  // The execution hosts' facts determine whether Codex can run, even when the caller is in the Codex-out phase.
  const mix = parseReviewMixPolicy(composeReviewMix(pack.raw, 'subscription'));
  const policy = { ...mix, whenBlocked: mix.whenBlocked.filter(reviewer => reviewer === 'grok') };
  const decision = decideReviewer({ pr, policy, signals: null });
  // REVIEW-CAP-ZERO-1209: the reviewer the caller named runs first (placement still falls through the mix order when it cannot).
  const explicit = explicitReviewerOf(opts, policy, r => { try { return reviewerModel(r, policy); } catch { return null; } });
  return { brain: { reviewer: explicit ?? decision.primary, decision } };
}

export async function withPlacedBrainAccount<T>(brain: PlacedReviewBrain | undefined, run: () => Promise<T>): Promise<T> {
  if (!brain) return run();
  const patch: Record<string, string | undefined> = {};
  // The default home is the CLI's own (no CLAUDE_CONFIG_DIR): naming it explicitly makes the CLI look for a different login (macOS
  // keychain entry per config dir) — 12-09 every claude-acp review on mshq ended «Authentication required» in 8 s → 3 in a row → out.
  // The placed account is a direct login — never the teamclaude proxy pool (resolveTeamclaudeReviewRoute reads this pin).
  if (brain.reviewer === 'claude-acp') {
    patch.CLAUDE_CONFIG_DIR = brain.account === 'default' ? undefined : accountHome(brain.account, loadClaudeHandsPolicy());
    patch[CLAUDE_ACCOUNT_PIN_ENV] = brain.account;
  }
  if (brain.reviewer === 'terra') {
    patch.ELANOUS_CODEX_ACCOUNT = brain.account;
    patch.ELANOUS_CODEX_ACCOUNT_HOME = undefined;
  }
  const saved = Object.keys(patch).map(key => [key, process.env[key]] as const);
  const apply = (key: string, value: string | undefined) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
  try {
    for (const [key, value] of Object.entries(patch)) apply(key, value);
    return await run();
  } finally {
    for (const [key, value] of saved) apply(key, value);
  }
}


// Pin the legacy CLI flags as well, so a host still running the previous release cannot reselect Claude for a Terra placement.
export function placedReviewArgv(pr: string, options: readonly string[], neutralOptions: readonly string[], brain: PlacedReviewBrain, defaultAcpBackend: boolean): string[] {
  const policy = loadReviewMixPolicy();
  const cfg = policy.reviewers[brain.reviewer];
  if (!brain.decision && !brain.fallback) {
    return [pr, ...options, ...(defaultAcpBackend && cfg.acpBackend ? ['--acp-backend', cfg.acpBackend] : [])];
  }
  const { selfReviewArgsFor } = require('../llm-route/route-cli.js') as typeof import('../llm-route/route-cli.js');
  return [pr, ...selfReviewArgsFor({ engine: cfg.engine, model: reviewerModel(brain.reviewer, policy) } as Parameters<typeof selfReviewArgsFor>[0]), ...neutralOptions];
}

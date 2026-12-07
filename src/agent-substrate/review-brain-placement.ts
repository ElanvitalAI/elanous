import { composeReviewMix, loadLlmPack } from '../kit/resource-facts/llm-pack.js';
import { decideReviewer, loadReviewMixPolicy, parseReviewMixPolicy, reviewerModel, type ReviewDecision, type Reviewer } from '../kit/review-mix/index.js';
import { accountHome, loadClaudeHandsPolicy } from '../kit/claude-hands/index.js';

export const REVIEW_BRAIN_ENV = 'ELANOUS_REVIEW_BRAIN';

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

/** The mix orders reviewers. The brain door resolves accounts on the execution hosts. */
export function reviewBrainRequest(pr: number, opts: { model?: string; acp?: boolean; acpModel?: string },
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
  return { brain: { reviewer: decision.primary, decision } };
}

export async function withPlacedBrainAccount<T>(brain: PlacedReviewBrain | undefined, run: () => Promise<T>): Promise<T> {
  if (!brain) return run();
  const patch: Record<string, string | undefined> = {};
  if (brain.reviewer === 'claude-acp') patch.CLAUDE_CONFIG_DIR = accountHome(brain.account, loadClaudeHandsPolicy());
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

// REVIEW-NATIVE-ACP-CHANNELS — the shared rules (read-only · subscription-only) and the channel order policy.
import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertNativeReviewSubscription, isReadOnlyReviewTool, NATIVE_REVIEW_PROVIDER } from './review-channel.js';
import { isReadOnlyReviewTool as acpRule } from './acp-reviewer.js';
import { loadReviewMixPolicy, parseReviewMixPolicy, reviewChannels, type ReviewMixPolicy } from '../kit/review-mix/index.js';
import { llmPackView } from '../kit/resource-facts/llm-pack.js';
import { grokSubscriptionOnlyRefusal } from '../grok/credential.js';
import { pinFixedReviewColumn } from '../kit/review-mix/fixed-column.fixture.js';
// REVIEW-SUPPLY-ADAPTIVE: these scenes test the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

describe('read-only: one rule for both channels', () => {
  test('the ACP approver uses the same function the native channel is documented against', () => {
    expect(acpRule).toBe(isReadOnlyReviewTool);
  });
  test.each([
    ['read', 'Read src/x.ts', true], ['search', 'Grep foo', true], [undefined, 'cat file', true],
    ['edit', 'Edit src/x.ts', false], ['execute', 'Bash: git push', false], ['delete', 'rm', false], [undefined, 'Write file', false],
    [undefined, 'Run npm install', false],
  ] as const)('%s / %s → %s', (kind, title, ok) => {
    expect(isReadOnlyReviewTool(kind, title)).toBe(ok);
  });
});

describe('no paid route: native runs on the subscription or fails visibly', () => {
  test('grok with only an API key (no subscription login) is refused', () => {
    expect(() => assertNativeReviewSubscription('grok', { grokCredentialKind: () => 'api_key' })).toThrow(/native-review-no-subscription:grok/);
    expect(() => assertNativeReviewSubscription('grok', { grokCredentialKind: () => undefined })).toThrow(/native-review-no-subscription:grok/);
    expect(() => assertNativeReviewSubscription('grok', { grokCredentialKind: () => 'subscription' })).not.toThrow();
  });
  test('only the subscription providers are native reviewers (the OpenAI API provider is not)', () => {
    expect(NATIVE_REVIEW_PROVIDER).toEqual({ terra: 'openai-codex', grok: 'grok' });
    expect(() => assertNativeReviewSubscription('openai-codex')).not.toThrow();
    expect(() => assertNativeReviewSubscription('openai')).toThrow(/native-review-no-subscription:openai/);
    expect(() => assertNativeReviewSubscription('openrouter')).toThrow(/native-review-no-subscription/);
  });

  test('GrokProvider subscriptionOnly: an API-key credential (or none) is refused; the subscription passes; off = unchanged', () => {
    expect(grokSubscriptionOnlyRefusal('api_key', true)).toMatch(/subscription-only/);
    expect(grokSubscriptionOnlyRefusal(undefined, true)).toMatch(/subscription-only/);
    expect(grokSubscriptionOnlyRefusal('subscription', true)).toBeNull();
    expect(grokSubscriptionOnlyRefusal('api_key', false)).toBeNull();
    // The provider consults it; the 401 → API-key downgrade is gone for every call (GROK-NATIVE-PRIMARY · CEO 12-03 19:3x).
    const src = readFileSync(join(import.meta.dir, '../llm.ts'), 'utf8');
    expect(src).toContain('grokSubscriptionOnlyRefusal(grokCred?.kind, opts.subscriptionOnly)');
    expect(src).not.toContain('resolveGrokCredential({ model: grokModel, skipSubscription: true })');
  });
});

describe('channel order policy (uses.yaml review.channel)', () => {
  const base = (): Record<string, unknown> => JSON.parse(JSON.stringify(llmPackView('review-mix'))) as Record<string, unknown>;
  const withChannel = (channel: unknown): ReviewMixPolicy => parseReviewMixPolicy({ ...base(), channel });

  test('native-first (default) · acp-first', () => {
    expect(reviewChannels('grok', 7, loadReviewMixPolicy())).toEqual(['native', 'acp']);
    expect(reviewChannels('grok', 7, withChannel({ order: 'acp-first' }))).toEqual(['acp', 'native']);
    expect(reviewChannels('claude-acp', 7, withChannel({ order: 'native-first' }))).toEqual(['acp']);
  });
  test('split: deterministic and sticky per PR, both channels used across PRs', () => {
    const p = withChannel({ order: 'split', split: { native: 1, acp: 1 } });
    const firsts = Array.from({ length: 40 }, (_, i) => reviewChannels('terra', 1000 + i, p)[0]);
    expect(new Set(firsts)).toEqual(new Set(['native', 'acp']));
    for (let i = 0; i < 40; i++) expect(reviewChannels('terra', 1000 + i, p)).toEqual(reviewChannels('terra', 1000 + i, p));
    // Every first channel is followed by the other one of the same subscription.
    for (let i = 0; i < 40; i++) expect(new Set(reviewChannels('terra', 1000 + i, p))).toEqual(new Set(['native', 'acp']));
  });
  test('refused: a native channel on Claude/agy (no sanctioned path) · acp without a backend · bad order', () => {
    const v = base();
    const reviewers = v.reviewers as Record<string, Record<string, unknown>>;
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...reviewers, 'claude-acp': { ...reviewers['claude-acp'], channels: ['native', 'acp'] } } })).toThrow(/no sanctioned native path/);
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...reviewers, 'gemini-acp': { ...reviewers['gemini-acp'], channels: ['native'] } } })).toThrow(/no sanctioned native path/);
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...reviewers, grok: { engine: 'grok', channels: ['native', 'acp'] } } })).toThrow(/acp needs acp_backend/);
    expect(() => withChannel({ order: 'random' })).toThrow(/channel.order/);
  });
});

// REVIEW-NATIVE-ACP-CHANNELS — the shared rules (read-only · subscription-only) and the channel order policy.
import { afterAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertNativeReviewSubscription, isReadOnlyReviewTool } from './review-channel.js';
import { isReadOnlyReviewTool as acpRule } from './acp-reviewer.js';
import { acpOnlyReviewerOfBackend, loadReviewMixPolicy, reviewerAttemptLane, NATIVE_SUBSCRIPTION_PROVIDERS, parseReviewMixPolicy, reviewChannels, reviewerLane, type ReviewMixPolicy } from '../kit/review-mix/index.js';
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
    // REVIEW-NO-HARDCODED-REVIEWERS: every native provider the shipped policy names is a subscription provider (no reviewer name here)
    const policy = loadReviewMixPolicy();
    const named = Object.values(policy.reviewers).flatMap((r) => (r.nativeProvider ? [r.nativeProvider] : []));
    expect(named).not.toEqual([]);
    for (const provider of [...named, ...NATIVE_SUBSCRIPTION_PROVIDERS]) {
      expect(() => assertNativeReviewSubscription(provider, { grokCredentialKind: () => 'subscription' })).not.toThrow();
    }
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
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...reviewers, 'claude-acp': { ...reviewers['claude-acp'], channels: ['native', 'acp'] } } })).toThrow(/no native_provider/);
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...reviewers, 'gemini-acp': { ...reviewers['gemini-acp'], channels: ['native'] } } })).toThrow(/no native_provider/);
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...reviewers, grok: { engine: 'grok', channels: ['native', 'acp'] } } })).toThrow(/acp needs acp_backend/);
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...reviewers, terra: { ...reviewers.terra, native_provider: 'openai' } } })).toThrow(/native_provider/);
    expect(() => withChannel({ order: 'random' })).toThrow(/channel.order/);
  });
});

// REVIEW-NO-HARDCODED-REVIEWERS (대표 12-17 07:5x): a reviewer's lane is read from its review.yaml row — the same policy gives the
// same lane as before (parity) and editing a row changes the lane with no code change (no reviewer name decides a lane).
describe('reviewer lane = its policy row (no name in code)', () => {
  const base = (): Record<string, unknown> => JSON.parse(JSON.stringify(llmPackView('review-mix'))) as Record<string, unknown>;
  const routes = { a: { engine: 'terra', model: 'gpt-terra-x' }, b: { engine: 'claude-acp', model: 'opus-x' }, c: { engine: 'gemini-neon-acp', model: 'neon-x' },
    d: { engine: 'agy-claude-acp', model: 'agy-claude-x' }, e: { engine: 'grok', model: 'grok-x' } };
  test('PARITY: shipped rows → the lanes the name branches gave (ACP rows → backend + tier · two-channel rows → native provider or ACP)', () => {
    const p = loadReviewMixPolicy();
    expect(reviewerLane('claude-acp', p, undefined, routes)).toEqual({ acp: true, acpBackend: 'claude', acpModel: 'opus-x', model: undefined });
    expect(reviewerLane('gemini-acp', p, 'acp', routes)).toEqual({ acp: true, acpBackend: 'agy', acpModel: 'neon-x', model: undefined });
    expect(reviewerLane('agy-claude', p, 'acp', routes)).toEqual({ acp: true, acpBackend: 'agy', acpModel: 'agy-claude-x', model: undefined });
    expect(reviewerLane('terra', p, 'native', routes)).toEqual({ acp: false, acpBackend: undefined, model: 'gpt-terra-x', nativeSubscriptionProvider: 'openai-codex' });
    expect(reviewerLane('terra', p, 'acp', routes)).toEqual({ acp: true, acpBackend: 'codex', acpModel: 'gpt-terra-x', model: undefined });
    expect(reviewerLane('grok', p, 'native', routes)).toEqual({ acp: false, acpBackend: undefined, model: 'grok-x', nativeSubscriptionProvider: 'grok' });
    // ACP-REVIEW-DEFAULT-MODEL-PIN parity: claude → claude-acp · agy → gemini-acp (first in policy order) · codex/grok (two-channel) → none
    expect(acpOnlyReviewerOfBackend('claude', p)).toBe('claude-acp');
    expect(acpOnlyReviewerOfBackend('agy', p)).toBe('gemini-acp');
    expect(acpOnlyReviewerOfBackend('codex', p)).toBeUndefined();
    expect(acpOnlyReviewerOfBackend('grok', p)).toBeUndefined();
  });
  test('RENAME-FREE: editing a row (not code) moves the lane — an ACP row given a native provider runs native · a native row made ACP-only pins its backend', () => {
    const v = base();
    const rv = v.reviewers as Record<string, Record<string, unknown>>;
    const edited = parseReviewMixPolicy({ ...v, reviewers: { ...rv,
      'claude-acp': { ...rv['claude-acp'], native_provider: 'openai-codex', channels: ['native', 'acp'] },
      terra: { ...rv.terra, native_provider: undefined, channels: ['acp'] } } });
    expect(reviewerLane('claude-acp', edited, 'native', routes)).toEqual({ acp: false, acpBackend: undefined, model: 'opus-x', nativeSubscriptionProvider: 'openai-codex' });
    expect(reviewerLane('terra', edited, undefined, routes)).toEqual({ acp: true, acpBackend: 'codex', acpModel: 'gpt-terra-x', model: undefined });
    expect(acpOnlyReviewerOfBackend('codex', edited)).toBe('terra');
    expect(acpOnlyReviewerOfBackend('claude', edited)).toBeUndefined();
    expect(() => reviewerLane('terra', edited, 'native', routes)).toThrow(/no native channel/);
  });
  test('NO-CHANNEL ATTEMPT (#47141 r1 m1): no channel named → a native lane has no subscription pin (old meaning) · a named native channel pins', () => {
    const p = loadReviewMixPolicy();
    expect(reviewerAttemptLane('terra', p, undefined, routes)).toEqual({ acp: false, acpBackend: undefined, model: 'gpt-terra-x' });
    expect(reviewerAttemptLane('grok', p, undefined, routes)).toEqual({ acp: false, acpBackend: undefined, model: 'grok-x' });
    expect(reviewerAttemptLane('terra', p, 'native', routes)).toEqual({ acp: false, acpBackend: undefined, model: 'gpt-terra-x', nativeSubscriptionProvider: 'openai-codex' });
    expect(reviewerAttemptLane('claude-acp', p, undefined, routes)).toEqual({ acp: true, acpBackend: 'claude', acpModel: 'opus-x', model: undefined });
  });
  test('BACKEND-DEFAULT (#47141 r1 should ②): the agy pin is the marked row, not the row order — reversing the rows keeps it', () => {
    const v = base();
    const rv = v.reviewers as Record<string, Record<string, unknown>>;
    const reversed = Object.fromEntries(Object.entries(rv).reverse());
    expect(acpOnlyReviewerOfBackend('agy', parseReviewMixPolicy({ ...v, reviewers: reversed }))).toBe('gemini-acp');
    const unmarked = { ...rv, 'gemini-acp': { ...rv['gemini-acp'], backend_default: undefined } };
    expect(acpOnlyReviewerOfBackend('agy', parseReviewMixPolicy({ ...v, reviewers: unmarked }))).toBeUndefined();
    expect(() => parseReviewMixPolicy({ ...v, reviewers: { ...rv, 'agy-claude': { ...rv['agy-claude'], backend_default: true } } })).toThrow(/two defaults for agy/);
  });
});

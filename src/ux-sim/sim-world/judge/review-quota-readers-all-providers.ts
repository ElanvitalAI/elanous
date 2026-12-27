import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { livePlacementDeps } from '../../../agent-substrate/review-placement.js';
import { llmAllocationPaths } from '../../../kit/llm-allocation/index.js';
import { llmPackView } from '../../../kit/resource-facts/llm-pack.js';
import { parseReviewMixPolicy, reviewersOf } from '../../../kit/review-mix/index.js';
import { claudeFuelPath, liveGrokQuotaIo, liveReviewDecision } from '../../../kit/review-mix/live.js';
import { llmUsageCachePath, writeLlmUsageSnapshot } from '../../../statusline/sources/llm-usage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-QUOTA-READERS-ALL-PROVIDERS',
  title: 'Review decisions and placement apply each provider’s measured weekly cap',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.now();
    const later = now + 86_400_000;
    const raw = llmPackView('review-mix') as Record<string, unknown>;
    const rules = raw.blocked as Record<string, object>;
    const REVIEWERS = reviewersOf(parseReviewMixPolicy(raw)); // REVIEW-NO-HARDCODED-REVIEWERS B3a: the policy's reviewer keys (no name list)
    const blocked = Object.fromEntries(REVIEWERS.map(r => [r, { ...rules[r], weekly_cap_percent: 50 }]));
    const policy = parseReviewMixPolicy({ ...raw, blocked: { ...raw.blocked as object, ...blocked } });
    const mix = { ...policy.mix, ...Object.fromEntries(REVIEWERS.map(r => [r, 1])) };
    const providers = ['claude', 'openai-codex', 'agy', 'grok'];
    const reviewers = providers.map(p => REVIEWERS.find(r => policy.blockRules[r]?.weeklyUsageProvider === p)!);
    if (reviewers.some(r => !r)) return { ok: false, diff: 'Missing catalog provider on parsed review rows' };
    const identity = { email: 'fixture@example.test', orgId: String(ctx.seed) };
    const fuel = claudeFuelPath(root);
    mkdirSync(dirname(fuel), { recursive: true });
    writeFileSync(fuel, JSON.stringify({ third: { identity, account: 'third', at: now, overage: false,
      windows: { seven_day: { used: 0.4, resetsAt: later, status: 'allowed' } } } }));
    const usage = llmUsageCachePath(root);
    const seed = (grok: number, observedAtMs = now) => writeLlmUsageSnapshot(usage, { ts: now, accounts: [
      { provider: 'codex', account: 'default', status: 'ok', usedPercent: 10, quotaObservations: [
        { account: 'default', pool: null, window: 'weekly', status: 'ok', remainingPercent: 30 }] },
      { provider: 'agy', account: 'pool', status: 'ok', usedPercent: 95, quotaObservations: [
        { account: 'default', pool: 'pool', window: 'week', status: 'ok', remainingPercent: 80, observedAtMs }] },
      { provider: 'grok', account: 'default', status: 'ok', usedPercent: grok },
    ] });
    const errors: string[] = [];
    const unknown = reviewers[0]!;
    const missing = parseReviewMixPolicy({ ...raw, blocked: { ...rules, ...blocked,
      [unknown]: { weekly_cap_percent: 50, weekly_usage: 'missing-provider' } } });
    const reason = livePlacementDeps(root, { mixPolicy: missing }).reviewerBlocked?.(unknown);
    if (typeof reason !== 'string' || !reason.includes(unknown) || !reason.includes('missing-provider') || !reason.includes('unmeasured')) {
      errors.push('Unknown provider did not block placement with both identifiers');
    }
    function check(label: string, expected: string) {
      const io = { ...liveGrokQuotaIo(root), claudeIdentity: () => identity, cached: () => 'unknown' as const };
      const d = liveReviewDecision(ctx.seed, { stateRoot: root, now, policy, grokQuota: io, codexLevel: () => 'L0',
        allocation: { mix, claudeAccount: 'third', claudeHome: root }, geminiBlocked: () => null, failing: () => ({}) });
      const placement = livePlacementDeps(root, { mixPolicy: policy, grokQuota: io });
      const verdicts = reviewers.map((r, i) => {
        const reasons = [d.blocked[r], placement.reviewerBlocked?.(r)];
        if (reasons.every(x => !x) && d.order.includes(r)) return 'allow';
        if (reasons.every(x => typeof x === 'string' && x.includes(r) && x.includes(providers[i]!) && x.includes('unmeasured')) && !d.order.includes(r)) return 'block';
        return 'mismatch';
      }).join(' ');
      ctx.recorder.event(label, { providers, verdicts, blocked: d.blocked });
      if (verdicts !== expected) errors.push(`${label}: ${verdicts} expected ${expected} (${d.line})`);
    }
    seed(60);
    check('both above 50', 'allow block allow block');
    seed(49);
    check('only Codex above 50', 'allow block allow allow');
    seed(49, now - 86_400_000);
    check('stale agy only', 'allow block block allow');
    unlinkSync(usage);
    check('missing usage cache', 'allow block block block');
    unlinkSync(fuel);
    seed(49);
    check('missing Claude fuel', 'block block allow allow');
    const ledger = llmAllocationPaths(root);
    mkdirSync(ledger.dir, { recursive: true });
    writeFileSync(ledger.snapshotPath, JSON.stringify({ schema: 'llm-allocation/v1', writtenBy: 'GUARDIAN', writtenAt: new Date(now).toISOString(),
      reviewRouting: { forbid: ['glm'], mix, whenBlocked: [] },
      claudeRotation: [{ account: 'third', reviewEligible: true, resetAt: later, sevenDayUsed: 0.4 }] }));
    check('Identity-free Guardian Claude rotation', 'block block allow allow');
    return errors.length ? { ok: false, diff: errors.join('\n') } : { ok: true };
  },
}];

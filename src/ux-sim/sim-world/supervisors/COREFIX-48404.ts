import { decideAllocation } from '../../../allocation/allocator.js';
import { DEFAULT_ALLOC_POLICY } from '../../../allocation/policy.js';
import { splitByPace } from '../../../kit/llm-supply/index.js';
import { pickRoute, type RoutePolicy } from '../../../llm-route/router.js';
import { planPodProvider } from '../../../task-orchestrator/surfaces/pod-account-broker.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-48404', title: 'Partial: allocator, supply, router and Pod broker curve fallbacks',
  async run(ctx) {
    const now = new Date('2026-12-20T00:00:00Z');
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const alloc = (used: number) => decideAllocation({ who: { kind: 'unattributed', id: 'unattributed', source: 'none', chain: [] }, purpose: { kind: 'p0-cell' }, resource: { type: 'llm', provider: 'claude' }, amount: {}, ttlMs: 1000 }, [], { ...DEFAULT_ALLOC_POLICY, providers: { claude: { windowCapPct: 100 } } }, { ts: now.getTime(), accounts: [{ provider: 'claude', account: 'default', usedPercent: used, status: 'ok' }] }, now);
    check('allocator', 'queued', alloc(85).status);
    check('allocator-control', 'granted', alloc(50).status);
    const account = (name: string, used: number, blocked: string | null) => ({ account: name, used, blocked, cap: 0.95, resetsAt: null });
    const split = (used: number) => splitByPace({ base: { 'claude-acp': 50, terra: 50 }, now: now.getTime(), policy: { floorPercent: 5, ceilingPercent: 100, minHours: 1, unknownResetHours: 168 }, supply: [{ member: 'claude-acp', blocked: null, accounts: [account('blocked', 0.1, 'blocked'), account('available', used, null)] }, { member: 'terra', blocked: null, accounts: [account('other', 0.5, null)] }] });
    const s = split(0.85);
    check('supply-share', 0, s.shares['claude-acp']);
    check('supply-account', null, s.rows.find(r => r.member === 'claude-acp')?.account);
    check('supply-control', true, split(0.5).shares['claude-acp'] > 0);
    const policy: RoutePolicy = { version: 1, capPct: 80, alarmTo: 'OP', routes: { claude: { provider: 'claude', accounts: ['default'], engine: 'claude-acp', model: 'claude', cost: 'subscription' } }, uses: { review: { order: ['claude'] } } };
    const route = (used: number, unhealthy: boolean, cap = 80) => pickRoute({ policy: { ...policy, capPct: cap }, use: 'review', usage: [{ provider: 'claude', account: 'default', usedPercent: used, status: 'ok' }], health: unhealthy ? { claude: { lastFailAt: now.toISOString(), lastClass: 'auth', failures: [], repairs: [] } } : {}, nowMs: now.getTime() }).route;
    check('route-cap', null, route(85, false));
    check('route-unhealthy', null, route(85, true, 100));
    check('route-control', 'claude', route(50, false));
    const pod = (grokCurve: number) => planPodProvider({ codexCandidates: [], grokSubscription: true, grokApiKey: false, grokApiKeyOptIn: false, codexCreditsStep: true, grokCurve }).provider;
    check('pod-credit-fallback', null, pod(0));
    check('pod-credit-control', 'grok', pod(1));
    ctx.recorder.event('curve-repair', { errors });
    return errors.length ? simWorldFailure(errors.join('\u2028')) : { ok: true };
  },
}];

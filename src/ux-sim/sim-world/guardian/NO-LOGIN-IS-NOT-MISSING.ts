// NO-LOGIN-IS-NOT-MISSING (12-24, review of #54916): a codex account the policy names before its login is here was told as «no usage fact» every pass,
// was shown as the account in use, and gave the reviewer choice room that nobody has. Real parts: the shipped policy, a real login store in a
// scratch folder, the guardian's phase judge and its published allocation.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { lintPack } from '../../../kit/resource-facts/llm-accounts.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { decideLlmAccounts } from '../../../kit/resource-facts/llm-decide.js';
import { computeLlmAllocation, loadRepoLlmAccountPack } from '../../../kit/llm-allocation/index.js';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { loadClaudeHandsPolicy } from '../../../kit/claude-hands/index.js';
import { planFuelPhase } from '../../../guardian-agent/fuel-phase.js';
import { codexAccountsWithoutLogin } from '../../../oauth/codex-account-store.js';
import { saveTokens } from '../../../oauth/store.js';
import type { SimWorldScenario } from '../types.js';

const PROVIDER = 'openai-codex', FULL = 100; // not-policy: a used window, percent

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-LOGIN-IS-NOT-MISSING', title: 'An account whose login is not here yet is neither missed nor shown as the one in use',
  async run(ctx) {
    const { pack } = lintPack(parse(llmAccountsViewYaml())), loaded = loadRepoLlmAccountPack();
    if (!pack || !loaded.pack) return { ok: false, reason: 'the shipped policy could not be read', diff: '' };
    const names = pack.providers[PROVIDER]!.order, now = new Date('2026-12-24T07:00:00Z');
    const store = (dir: string, have: readonly string[]): string => {
      const root = join(ctx.universeRoot, dir), path = join(root, 'auth.json'); mkdirSync(root, { recursive: true });
      for (const n of have) saveTokens(n === 'default' ? PROVIDER : `${PROVIDER}:${n}`, { accessToken: 'stand-in', refreshToken: 'stand-in', expiresAt: +now + 3_600_000 } as never, { mirrorCodex: false, codexHome: join(root, n) }, path);
      return path;
    };
    const others = names.filter(n => n !== 'fourth');
    const broken = join(ctx.universeRoot, 'broken.json'); writeFileSync(broken, '{');
    const without = { three: codexAccountsWithoutLogin(store('three', others), names), four: codexAccountsWithoutLogin(store('four', names), names),
      empty: codexAccountsWithoutLogin(join(ctx.universeRoot, 'none.json'), names), broken: codexAccountsWithoutLogin(broken, names) };
    // The three are used up and the fourth has no usage row at all: what the guardian reads today.
    const plan = (have: readonly string[], noLogin: ReadonlySet<string> | undefined) => planFuelPhase({ pack, revision: 'scene', prev: null, credits: {}, maintenance: false, ceoApproved: [], now, day: '2026-12-24', noLogin,
      usage: have.map(account => ({ provider: 'codex', account, usedPercent: FULL, status: 'ok' as const })) });
    const before = plan(others, without.three), lost = plan(others.slice(1), without.three);
    const mine = (ids: readonly string[]) => ids.filter(id => id.startsWith(PROVIDER));
    const shown = (noLogin: ReadonlySet<string> | undefined) => computeLlmAllocation({
      llmDecision: decideLlmAccounts({ loaded, events: [], now, state: { event: 'llm-state', at: now.toISOString(), by: 'GUARDIAN', revision: 'scene', phase: 'normal', phaseSince: now.toISOString(),
        levels: Object.fromEntries(names.map(n => [`${PROVIDER}:${n}`, { level: n === 'fourth' ? 'L0' : 'L3', since: now.toISOString(), remainingPercent: n === 'fourth' ? null : 0 }])) } as never }),
      noLogin, llmPack: loaded.pack, reviewMix: loadReviewMixPolicy(), claudeHands: loadClaudeHandsPolicy(), claudeAccounts: [], grokUsable: true, weeklyUsableAt: () => true, now });
    const early = shown(without.three), later = shown(without.four);
    const seen = {
      three: [...without.three], four: [...without.four], empty: [...without.empty], broken: [...without.broken],
      told: mine(before.noFact), toldWhenLost: mine(lost.noFact), paidPhase: ['credits-default', 'fallback-openrouter'].includes(before.state.phase),
      inUseBefore: early.activeCodexAccount === 'fourth', listedBefore: early.codexAccounts.some(a => a.account === 'fourth'), inUseAfter: later.activeCodexAccount,
    };
    ctx.recorder.event('no-login-is-not-missing', seen);
    const want = { three: [`${PROVIDER}:fourth`], four: [], empty: [], broken: [], told: [], toldWhenLost: [`${PROVIDER}:${others[0]}`], paidPhase: false, inUseBefore: false, listedBefore: false, inUseAfter: 'fourth' };
    const diff = Object.entries(want).filter(([k, v]) => JSON.stringify(seen[k as keyof typeof seen]) !== JSON.stringify(v))
      .map(([k, v]) => `${k}: wanted ${JSON.stringify(v)}, got ${JSON.stringify(seen[k as keyof typeof seen])}`).join('; ');
    return diff ? { ok: false, reason: 'an account without a login is still counted', diff } : { ok: true };
  },
}];

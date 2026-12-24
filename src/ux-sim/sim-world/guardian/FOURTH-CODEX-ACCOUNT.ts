// FOURTH-CODEX-ACCOUNT (CEO 12-24 «one more codex subscription»): the shipped policy names the account before its login exists.
// Real parts: graphs/policies/llm/accounts.yaml through its reader, the guardian's phase judge, the relay's account chooser.
import type { SimWorldScenario } from '../types.js';
import { parse } from 'yaml';
import { lintPack, type LlmAccountPack } from '../../../kit/resource-facts/llm-accounts.js';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { planFuelPhase } from '../../../guardian-agent/fuel-phase.js';
import { RelayCodexAccounts, type RelayCodexAccount } from '../../../llm/brain-relay/codex-accounts.js';

const PROVIDER = 'openai-codex';
const FULL = 100, FRESH = 1; // not-policy: a used window and a new one, percent

/** The accounts the relay may choose from: the policy's own lines, with the use each scene gives. */
function offered(pack: LlmAccountPack, used: Readonly<Record<string, number>>): RelayCodexAccount[] {
  const p = pack.providers[PROVIDER]!;
  return p.order.filter(name => name in used).map(name => ({ name, usedPercent: used[name]!,
    capPercent: p.accounts[name]!.capPercent ?? 0, mayPay: p.accounts[name]!.credits !== false }));
}
const chosen = (pack: LlmAccountPack, used: Readonly<Record<string, number>>): string | null => {
  const relay = new RelayCodexAccounts({ accounts: () => offered(pack, used), holdPercent: () => FULL, liveMs: () => 60_000 });
  const pick = relay.pick('one conversation');
  return 'account' in pick ? pick.account : null;
};
function phaseOf(pack: LlmAccountPack, used: Readonly<Record<string, number>>, now: Date): string {
  return planFuelPhase({ pack, revision: 'scene', prev: null, credits: {}, maintenance: false, ceoApproved: [], now, day: '2026-12-24',
    usage: Object.entries(used).map(([account, usedPercent]) => ({ provider: 'codex', account, usedPercent, status: 'ok' as const })) }).state.phase;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FOURTH-CODEX-ACCOUNT',
  title: 'A fourth codex account takes work up to its line, never pays, and is nobody\'s before its login is brought in',
  async run(ctx) {
    const { pack } = lintPack(parse(llmAccountsViewYaml()));   // the shipped files, not this host's overlay
    const row = pack?.providers[PROVIDER]?.accounts.fourth;
    if (!pack || !row) return { ok: false, reason: 'the policy does not name the fourth account', diff: 'accounts.yaml providers.openai-codex.accounts.fourth is missing' };
    const others = pack.providers[PROVIDER]!.order.filter(n => n !== 'fourth');
    const full = Object.fromEntries(others.map(n => [n, FULL]));
    const line = row.capPercent ?? 0, now = new Date('2026-12-24T07:00:00Z');
    const seen = {
      line, credits: row.credits, authoring: row.uses.authoring,
      fresh: chosen(pack, { ...full, fourth: FRESH }),
      underItsLine: chosen(pack, { ...full, fourth: line - 1 }),
      atItsLine: chosen(pack, { ...full, fourth: line }),
      beforeItsLogin: chosen(pack, full),
      // the three others are used up: paid credits wait while the fourth has room, and open on the first account only
      paidWithRoom: ['credits-default', 'fallback-openrouter'].includes(phaseOf(pack, { ...full, fourth: FRESH }, now)),
      phaseAllFull: phaseOf(pack, { ...full, fourth: FULL }, now),
      paidWhenAllFull: Object.keys(pack.phases.find(p => p.name === 'credits-default')?.set.credits ?? {}),
    };
    ctx.recorder.event('fourth-codex-account', seen);
    const want = {
      line: 95, credits: false, authoring: false, fresh: 'fourth', underItsLine: 'fourth', atItsLine: null, beforeItsLogin: null,
      paidWithRoom: false, phaseAllFull: 'credits-default', paidWhenAllFull: [`${PROVIDER}:default`],
    };
    const diff = Object.entries(want).filter(([k, v]) => JSON.stringify(seen[k as keyof typeof seen]) !== JSON.stringify(v))
      .map(([k, v]) => `${k}: wanted ${JSON.stringify(v)}, got ${JSON.stringify(seen[k as keyof typeof seen])}`).join('; ');
    return diff ? { ok: false, reason: 'the fourth account does not follow its policy row', diff } : { ok: true };
  },
}];

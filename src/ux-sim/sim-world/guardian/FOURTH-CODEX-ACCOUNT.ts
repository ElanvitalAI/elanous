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
const SCENE_NOW = new Date('2026-12-24T07:00:00Z');

type SceneUsage = Readonly<Record<string, number | undefined>>;

function phasePlanOf(pack: LlmAccountPack, used: SceneUsage, now: Date): ReturnType<typeof planFuelPhase> {
  return planFuelPhase({ pack, revision: 'scene', prev: null, credits: {}, maintenance: false, ceoApproved: [], now, day: '2026-12-24',
    usage: Object.entries(used).filter(([, usedPercent]) => usedPercent !== undefined)
      .map(([account, usedPercent]) => ({ provider: 'codex', account, usedPercent: usedPercent!, status: 'ok' as const })) });
}

/** The phase judge names a phase; its YAML rule is the phase output consumed by the relay. */
function phaseRule(pack: LlmAccountPack, phase: ReturnType<typeof planFuelPhase>): LlmAccountPack['phases'][number] | undefined {
  return pack.phases.find(p => p.name === phase.state.phase);
}

/** The accounts the relay may choose from: the policy's own lines, with the use each scene gives and the judged phase. */
function offered(pack: LlmAccountPack, used: SceneUsage, phase = phasePlanOf(pack, used, SCENE_NOW)): RelayCodexAccount[] {
  const p = pack.providers[PROVIDER]!;
  const rule = phaseRule(pack, phase);
  const skipped = new Set(rule?.set.skip ?? []);
  const phaseCredits = rule?.set.credits ?? {};
  return p.order.filter(name => name in used && !skipped.has(`${PROVIDER}:${name}`)).map(name => ({ name, usedPercent: used[name],
    capPercent: p.accounts[name]!.capPercent ?? 0,
    mayPay: Object.hasOwn(phaseCredits, `${PROVIDER}:${name}`) ? phaseCredits[`${PROVIDER}:${name}`]! : p.accounts[name]!.credits !== false }));
}
const chosen = (pack: LlmAccountPack, used: SceneUsage, phase = phasePlanOf(pack, used, SCENE_NOW)): string | null => {
  const relay = new RelayCodexAccounts({ accounts: () => offered(pack, used, phase), holdPercent: () => FULL, liveMs: () => 60_000 });
  const pick = relay.pick('one conversation');
  return 'account' in pick ? pick.account : null;
};
function phaseOf(pack: LlmAccountPack, used: Readonly<Record<string, number>>, now: Date): string {
  return phasePlanOf(pack, used, now).state.phase;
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
    const line = row.capPercent ?? 0, now = SCENE_NOW;
    const allFullPlan = phasePlanOf(pack, { ...full, fourth: FULL }, now);
    const allFullRule = phaseRule(pack, allFullPlan);
    const allFullOffered = offered(pack, { ...full, fourth: FULL }, allFullPlan);
    const seen = {
      line, credits: row.credits, authoring: row.uses.authoring,
      fresh: chosen(pack, { ...full, fourth: FRESH }),
      underItsLine: chosen(pack, { ...full, fourth: line - 1 }),
      atItsLine: chosen(pack, { ...full, fourth: line }),
      beforeItsLogin: chosen(pack, full),
      // the three others are used up: paid credits wait while the fourth has room, and open on the first account only
      paidWithRoom: ['credits-default', 'fallback-openrouter'].includes(phaseOf(pack, { ...full, fourth: FRESH }, now)),
      phaseAllFull: allFullPlan.state.phase,
      // The credits phase is the judge's output, and the relay sees its set rather than a second static policy lookup.
      paidWhenAllFull: Object.keys(allFullRule?.set.credits ?? {}),
      fourthMayPayInCredits: allFullOffered.find(account => account.name === 'fourth')?.mayPay ?? null,
      defaultMayPayInCredits: allFullOffered.find(account => account.name === 'default')?.mayPay ?? null,
      // Keep the judged credits-default phase while probing a fresh default: its phase permission opens it, never fourth.
      phaseCreditProbe: chosen(pack, { ...full, default: FRESH, fourth: FULL }, allFullPlan),
      fourthChosenInCredits: chosen(pack, { ...full, fourth: FULL }, allFullPlan),
    };
    ctx.recorder.event('fourth-codex-account', seen);
    const want = {
      line: 95, credits: false, authoring: false, fresh: 'fourth', underItsLine: 'fourth', atItsLine: null, beforeItsLogin: null,
      paidWithRoom: false, phaseAllFull: 'credits-default', paidWhenAllFull: [`${PROVIDER}:default`],
      fourthMayPayInCredits: false, defaultMayPayInCredits: true, phaseCreditProbe: 'default', fourthChosenInCredits: null,
    };
    const diff = Object.entries(want).filter(([k, v]) => JSON.stringify(seen[k as keyof typeof seen]) !== JSON.stringify(v))
      .map(([k, v]) => `${k}: wanted ${JSON.stringify(v)}, got ${JSON.stringify(seen[k as keyof typeof seen])}`).join('; ');
    return diff ? { ok: false, reason: 'the fourth account does not follow its policy row', diff } : { ok: true };
  },
}];

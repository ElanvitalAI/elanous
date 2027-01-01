// kit/brain-door/llm-hook — the brain door at the LLM call layer (src/llm.ts), so EVERY turn — a fleet child's harness graph node,
// a hand, a loop voice, the TUI — feeds the receptor and walks around a held brain without its caller knowing (대표 12-04 06:48
// «함대가 LLM 문제까지 크게 고민 없이»):
//   failure  = streamLLM's provider failure (before the in-turn fallback) → `brain-observed` fail on this host (classified)
//   fallback = the subscription ladder (uses.yaml subscription_fallback) skips a step the door holds on this host now
// Both are fail-soft: the door never stops a turn — an error here is logged and the turn goes on as before.
// Runtime provider names (`acp:claude` · `acp:agy` · `openai-codex` · `grok` · `glm` · `openrouter`) → brain-door.yaml providers.
import { debug } from '../../debug/log.js';

const runtimeToCatalog = (name: string): string => name.replace(/^acp:/u, '');

/** Report one failed provider call of this process (fail-soft · never throws). */
export function reportLlmProviderFailure(providerName: string, model: string | undefined, error: string, consumer = 'llm.turn', account?: string): void {
  try {
    const { liveBrainDoor, usageOf } = require('./live.js') as typeof import('./live.js');
    const door = liveBrainDoor();
    const { policy } = door.policy();
    if (!policy) return;
    const { effectiveCodexAccountName } = require('../../oauth/codex-account-override.js') as typeof import('../../oauth/codex-account-override.js');
    const catalog = runtimeToCatalog(providerName);
    if (!policy.providers[catalog]) return; // a provider the door does not supply (local · test fakes)
    // The account this call was sent on, when one was named: its failure holds it and no other (12-30: one slow account's timeouts, written
    // without its name, held all four at HQ for 32 minutes at a time, and only the slow one was asked and came free again). A used-up quota
    // or a refusal by policy keeps its wide hold: this road reads neither from the account itself.
    const { classifyBrainError } = require('./door.js') as typeof import('./door.js');
    const { codexRefusedAccount } = require('../resource-facts/codex-account-refusal.js') as typeof import('../resource-facts/codex-account-refusal.js');
    const cls = classifyBrainError(error, policy, new Date()).class;
    // Quota and unattributed policy refusals keep the wide ('*') hold across all accounts.
    const wideHold = cls === 'quota' || (cls === 'policy' && !codexRefusedAccount(error));
    const trimmedAccount = account?.trim();
    const scopedAccount = !wideHold && trimmedAccount ? trimmedAccount : undefined;
    if (scopedAccount) {
      door.report({
        candidate: {
          id: model ? `${providerName}:${model}` : providerName,
          provider: usageOf(policy, catalog),
          ...(scopedAccount ? { account: scopedAccount } : {}),
        },
        result: { ok: false, error },
        consumer,
      });
    } else {
      const wide = ['quota', 'policy'].includes(classifyBrainError(error, policy, new Date()).class);
      const account = catalog === 'openai-codex' && !wide ? effectiveCodexAccountName() ?? null : null;
      door.report({ candidate: { id: model ? `${providerName}:${model}` : providerName, provider: usageOf(policy, catalog), account }, result: { ok: false, error }, consumer });
    }
  } catch (e) { try { debug.log('brain-door', 'llm-hook-report-failed', { provider: providerName, error: String(e).slice(0, 160) }, { level: 'warn' }); } catch { /* */ } }
}

/** The hold of one named account alone (null = it has none of its own): what the choice BETWEEN accounts asks. One used-up quota holds the
 *  whole provider; read as a fault of each account it would take every one of them out of the choice and end the pin of every run. */
export function brainAccountHeldHere(providerName: string, account: string): string | null {
  try {
    const { liveBrainDoor, thisHost, usageOf } = require('./live.js') as typeof import('./live.js');
    const door = liveBrainDoor(), { policy } = door.policy(), catalog = runtimeToCatalog(providerName);
    return policy?.providers[catalog] ? door.ownHoldNow(thisHost(), usageOf(policy, catalog), account) : null;
  } catch { return null; }
}

/** The door's hold on this runtime provider on this host now (null = free / unknown / the door is unavailable). */
export function brainHeldHere(providerName: string, account = '*'): string | null {
  try {
    const { liveBrainDoor, thisHost, usageOf } = require('./live.js') as typeof import('./live.js');
    const door = liveBrainDoor();
    const { policy } = door.policy();
    const catalog = runtimeToCatalog(providerName);
    if (!policy?.providers[catalog]) return null;
    return door.holdNow(thisHost(), usageOf(policy, catalog), account);
  } catch { return null; }
}

/** Why a turn may not move to this subscription by itself on this host (null = it may). A vendor whose logins are measured per account
 *  (Claude) gets the door's full answer: its stop line, a forbidden or paid-suspect account, a login nobody measured. Others: the hold. */
export function brainOutHere(providerName: string): string | null {
  const held = brainHeldHere(providerName);
  if (held) return held;
  const catalog = runtimeToCatalog(providerName);
  try {
    const { liveBrainDoor, usageOf } = require('./live.js') as typeof import('./live.js');
    const door = liveBrainDoor();
    const { policy } = door.policy();
    if (!policy?.providers[catalog]?.hostLogin) return null;
    const provider = usageOf(policy, catalog);
    const choice = door.ask({ role: 'implement', candidates: door.candidatesFor('implement').filter(c => c.provider === provider), quiet: true });
    return choice.ok ? null : choice.refused;
  } catch (e) { return catalog === 'claude' ? `brain door unreadable: ${String(e).slice(0, 160)}` : null; }
}

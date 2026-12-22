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
export function reportLlmProviderFailure(providerName: string, model: string | undefined, error: string, consumer = 'llm.turn'): void {
  try {
    const { liveBrainDoor, usageOf } = require('./live.js') as typeof import('./live.js');
    const door = liveBrainDoor();
    const { policy } = door.policy();
    if (!policy) return;
    const catalog = runtimeToCatalog(providerName);
    if (!policy.providers[catalog]) return; // a provider the door does not supply (local · test fakes)
    door.report({ candidate: { id: model ? `${providerName}:${model}` : providerName, provider: usageOf(policy, catalog) }, result: { ok: false, error }, consumer });
  } catch (e) { try { debug.log('brain-door', 'llm-hook-report-failed', { provider: providerName, error: String(e).slice(0, 160) }, { level: 'warn' }); } catch { /* */ } }
}

/** The door's hold on this runtime provider on this host now (null = free / unknown / the door is unavailable). */
export function brainHeldHere(providerName: string): string | null {
  try {
    const { liveBrainDoor, thisHost, usageOf } = require('./live.js') as typeof import('./live.js');
    const door = liveBrainDoor();
    const { policy } = door.policy();
    const catalog = runtimeToCatalog(providerName);
    if (!policy?.providers[catalog]) return null;
    return door.holdNow(thisHost(), usageOf(policy, catalog), '*');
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

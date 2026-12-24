// BASE-VOICES-ASK-THE-OTHER-ACCOUNTS — four agents had one subscription step left (one account), so with that account full they could only
// answer with facts while two others had room. Shipped cards and policy through the real agentVoiceLlm; only the answers are played.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LLM } from '../../../kit/resource-facts/defaults.js';
import { agentVoiceLlm, loopVoicePolicy, resetExhaustedVoiceProviders, type RoleLlmDeps } from '../../../loop-agent/role-llm.js';
import { lintAgentYaml } from '../../../loop-agent/v3/agent-yaml.js';
import { currentCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const CARDS = join(import.meta.dir, '../../../../graphs/loop-agents');
const NOW = new Date('2026-12-24T01:00:00Z');
const BASE = ['admin', 'gate-desk', 'memory-steward', 'rail-canary'];
interface Case { readonly full?: readonly string[]; readonly refuses?: readonly string[]; readonly pace?: Readonly<Record<string, number>> }

async function ask(agent: string, codex: readonly string[], c: Case): Promise<{ asked: string[]; answered: boolean }> {
  resetExhaustedVoiceProviders();
  const asked: string[] = [];
  const dir = join(CARDS, agent);
  const model = lintAgentYaml(readFileSync(join(dir, 'agent.yaml'), 'utf8'), dir).compiled?.voice.model ?? null;
  const deps: RoleLlmDeps = {
    resolve: () => ({ provider: 'openrouter', model: 'role-model' }),
    fallbacks: () => [],
    provider: (name, m) => ({ name, model: m }),
    stream: async (_m, opts) => {
      const provider = (opts.provider as { name: string }).name, who = provider === 'openai-codex' ? currentCodexAccountOverride() ?? '?' : provider;
      asked.push(who);
      if (c.refuses?.includes(who)) throw new Error('refused');
      return 'answer';
    },
  };
  const { llm } = agentVoiceLlm({ id: agent, voice: { role: 'coordinator', model } }, { site: `loop-agent:${agent}` }, deps, loopVoicePolicy(), undefined, {
    sample: () => ({ levels: Object.fromEntries(codex.map(a => [a, c.full?.includes(a) ? 'L3' : 'L0'])), at: NOW.toISOString(), grokQuota: 'exhausted' }), now: () => NOW.getTime(),
    pace: () => Object.fromEntries(Object.entries(c.pace ?? {}).map(([a, pace]) => [`openai-codex:${a}`, { pace }])),
  });
  try { await llm!.complete('sys', 'mail'); return { asked, answered: true }; } catch { return { asked, answered: false }; }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const luna = Object.values(DEFAULT_LLM.routes).filter(r => r.provider === 'codex' && r.engine === 'luna' && r.cost === 'subscription' && r.accounts?.length === 1);
  const codex = luna.map(r => r.accounts![0]!), [first, second, third] = codex as [string, string, string];
  const seen: Record<string, unknown> = { codex };
  let wrong: string | null = codex.length < 3 ? 'the catalog has fewer than three luna accounts' : null;
  const want = (what: string, got: { asked: string[]; answered: boolean }, asked: readonly string[], answered: boolean): void => {
    seen[what] = got;
    if (!wrong && (got.answered !== answered || JSON.stringify(got.asked) !== JSON.stringify(asked))) wrong = what;
  };
  for (const a of BASE) {
    want(`${a}: the account with the most room is asked first`, await ask(a, codex, { pace: { [first]: 1.4, [second]: 0.9, [third]: 0.2 } }), [third], true);
    want(`${a}: a full account is passed over`, await ask(a, codex, { full: [third], pace: { [first]: 1.4, [second]: 0.9, [third]: 0.2 } }), [second], true);
    want(`${a}: a refusal goes on to the next account`, await ask(a, codex, { refuses: [third, second], pace: { [first]: 1.4, [second]: 0.9, [third]: 0.2 } }), [third, second, first], true);
    want(`${a}: with no pace read the declared account is first`, await ask(a, codex, {}), [first], true);
    want(`${a}: every account full = nothing is asked`, await ask(a, codex, { full: codex }), [], false);
  }
  // edge: a voice whose grade names several subscriptions keeps that order
  want('a longer list keeps its order', await ask('brd', codex, { pace: { [first]: 1.4, [second]: 0.9, [third]: 0.2 } }), [first], true);
  ctx.recorder.event('base-voices-other-accounts', seen);
  return wrong ? { ok: false, reason: wrong, diff: JSON.stringify(seen[wrong] ?? seen) } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'BASE-VOICES-ASK-THE-OTHER-ACCOUNTS', title: 'A voice with one subscription step asks the same model on the other accounts, the one with the most room first, and pays nothing', run },
];

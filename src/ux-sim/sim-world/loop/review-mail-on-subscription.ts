// REVIEW-MAIL-ON-SUBSCRIPTION — the shipped review-loop card and the shipped loop-voice policy, driven through the real agentVoiceLlm.
// 12-23: grok was near its cap, so 52 of 103 mail answers of REVIEW-LOOP went to OpenRouter (14 of them to GLM).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_LLM } from '../../../kit/resource-facts/defaults.js';
import { agentVoiceLlm, loopVoicePolicy, resetExhaustedVoiceProviders, type RoleLlmDeps } from '../../../loop-agent/role-llm.js';
import { lintAgentYaml } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = join(import.meta.dir, '..', '..', '..', '..');
const NOW = Date.parse('2026-12-23T23:18:55Z');
const CODEX_ACCOUNTS = [...new Set(Object.values(DEFAULT_LLM.routes).filter(r => r.provider === 'codex').flatMap(r => [...(r.accounts ?? [])]))];
type Row = { answered: string | null; asked: string[]; paid: string[] };

/** One mail answer: `down` = providers that fail · `full` = every codex subscription window is full. */
async function answer(agent: string, down: readonly string[], full = false): Promise<Row> {
  resetExhaustedVoiceProviders();
  const dir = join(REPO, 'graphs', 'loop-agents', agent);
  const model = lintAgentYaml(readFileSync(join(dir, 'agent.yaml'), 'utf8'), dir).compiled?.voice.model ?? null;
  const asked: string[] = [];
  const deps: RoleLlmDeps = {
    resolve: () => ({ provider: 'openai-codex', model: 'role-model' }),
    fallbacks: () => [{ provider: 'openrouter', model: 'tail-model' }],
    provider: (name, m) => ({ name, model: m }),
    stream: async (_m, opts) => {
      const provider = (opts.provider as { name: string }).name;
      asked.push(`${provider}/${String(opts.model)}`);
      if (down.includes(provider)) throw new Error(`${provider} refused`);
      return 'answer';
    },
  };
  const levels = Object.fromEntries(CODEX_ACCOUNTS.map(a => [a, full ? 'L3' : 'L0']));
  const { llm } = agentVoiceLlm({ id: agent, voice: { role: 'coordinator', model } }, { site: `loop-agent:${agent}` }, deps, loopVoicePolicy(), undefined,
    { sample: () => ({ levels, at: new Date(NOW).toISOString(), grokQuota: 'exhausted' }), now: () => NOW });
  let answered: string | null = null;
  try { answered = (await llm!.complete('sys', 'mail')).model; } catch { answered = null; }
  return { answered, asked, paid: asked.filter(a => a.startsWith('openrouter/') || /glm/iu.test(a)) };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows = {
    // The day of the finding: grok at its cap, the codex subscription open.
    grokAtCap: await answer('review-loop', []),
    // Edge 1: codex answers nothing — the other subscriptions of the grade answer.
    codexDown: await answer('review-loop', ['openai-codex']),
    // Edge 2: every codex window is full and the other subscriptions fail — no answer, and nothing paid was asked.
    nothingLeft: await answer('review-loop', ['agy', 'anthropic', 'claude-acp', 'claude'], true),
    // Edge 3: a voice outside the list keeps its last step as before.
    otherVoice: await answer('run-doctor', ['openai-codex', 'agy', 'grok', 'anthropic', 'claude-acp', 'claude']),
  };
  ctx.recorder.event('review-mail-on-subscription', rows);
  const bad = (reason: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(rows) });
  if (!rows.grokAtCap.answered?.startsWith('openai-codex/')) return bad('the codex subscription did not answer the mail');
  if (!rows.codexDown.answered) return bad('no other subscription answered while codex was down');
  if (rows.nothingLeft.answered !== null) return bad('an answer came although every subscription was out');
  for (const k of ['grokAtCap', 'codexDown', 'nothingLeft'] as const) if (rows[k].paid.length) return bad(`${k}: a paid or GLM step was asked`);
  if (rows.otherVoice.answered !== 'openrouter/tail-model') return bad('a voice outside declared_chain_only lost its last step');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REVIEW-MAIL-ON-SUBSCRIPTION', title: 'REVIEW-LOOP answers mail on subscriptions only: no OpenRouter, no GLM, also when every subscription is out', run },
];

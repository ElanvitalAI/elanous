// VOICES-ON-SUBSCRIPTION — the shipped cards of the fifteen agents and the shipped loop-voice policy, driven through the real agentVoiceLlm
// and the real mail answer (voiceAgent). 12-24: their voices ended on OpenRouter when the subscriptions were busy.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LLM } from '../../../kit/resource-facts/defaults.js';
import { catalogModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { kpiLine, listCards } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { agentVoiceLlm, loopVoicePolicy, resetExhaustedVoiceProviders, type RoleLlmDeps } from '../../../loop-agent/role-llm.js';
import { voiceAgent } from '../../../loop-agent/runtime.js';
import { lintAgentYaml } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const CARDS = join(import.meta.dir, '../../../../graphs/loop-agents');
const NOW = new Date('2026-12-24T01:00:00Z');
const FIFTEEN = ['admin', 'gate-desk', 'memory-steward', 'rail-canary', 'mk-super-agent', 'ux-super-agent', 'brd', 'dsp', 'fed-auditor', 'judge-butler',
  'release-rocket', 'steward-mail', 'tc-super-agent', 'train-manager', 'trigger-steward'];
const UNCHANGED = ['guardian', 'run-doctor'];
const CODEX = [...new Set(Object.values(DEFAULT_LLM.routes).filter(r => r.provider === 'codex').flatMap(r => [...(r.accounts ?? [])]))];
type Row = { asked: string[]; answered: string | null };

function voice(agent: string, asked: string[], o: { readonly up: boolean; readonly full: readonly string[] }) {
  resetExhaustedVoiceProviders();
  const dir = join(CARDS, agent);
  const model = lintAgentYaml(readFileSync(join(dir, 'agent.yaml'), 'utf8'), dir).compiled?.voice.model ?? null;
  const deps: RoleLlmDeps = {
    resolve: () => ({ provider: 'openrouter', model: 'role-model' }),
    fallbacks: () => [{ provider: 'openrouter', model: 'tail-model' }],
    provider: (name, m) => ({ name, model: m }),
    stream: async (_m, opts) => {
      const provider = (opts.provider as { name: string }).name;
      asked.push(`${provider}/${String(opts.model)}`);
      if (!o.up && provider !== 'openrouter') throw new Error(`${provider} refused`);
      return 'answer';
    },
  };
  return agentVoiceLlm({ id: agent, voice: { role: 'coordinator', model } }, { site: `loop-agent:${agent}` }, deps, loopVoicePolicy(), undefined,
    { sample: () => ({ levels: Object.fromEntries(CODEX.map(a => [a, o.full.includes(a) ? 'L3' : 'L0'])), at: NOW.toISOString(), grokQuota: 'exhausted' }), now: () => NOW.getTime() }).llm;
}
async function ask(agent: string, o: { readonly up: boolean; readonly full: readonly string[] }): Promise<Row> {
  const asked: string[] = [];
  try { return { asked, answered: (await voice(agent, asked, o)!.complete('sys', 'mail')).model }; } catch { return { asked, answered: null }; }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'voices-sub-'));
  const saved = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE };
  Object.assign(process.env, { ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' });
  try {
    const paid = (r: Row): boolean => r.asked.some(a => a.startsWith('openrouter/'));
    // Match the exact provider/model pair, not just a provider prefix: a provider can have both paid and subscription routes.
    const subscriptions = new Set(Object.values(DEFAULT_LLM.routes).filter(r => r.cost === 'subscription')
      .map(r => `${r.provider === 'codex' ? 'openai-codex' : r.provider}/${r.model}`));
    const credits = new Set(Object.values(DEFAULT_LLM.routes).filter(r => r.cost !== 'subscription')
      .map(r => `${r.provider === 'codex' ? 'openai-codex' : r.provider}/${r.model}`));
    const forbidden = (calls: readonly string[]) => calls.filter(call => !subscriptions.has(call) || credits.has(call));
    const open: Record<string, Row> = {}, out: Record<string, Row> = {}, overlaid: Record<string, Row> = {}, unchanged: Record<string, Row> = {};
    const otherOverlays: Record<string, Record<string, Row>> = {};
    for (const a of FIFTEEN) {
      open[a] = await ask(a, { up: true, full: [] });                      // grok at its cap, the codex subscriptions open
      out[a] = await ask(a, { up: false, full: CODEX });                   // every subscription is out
      mkdirSync(join(root, 'loop-agents', a), { recursive: true });
      writeFileSync(join(root, 'loop-agents', a, 'voice-model.json'), JSON.stringify({ model: 'route:luna-openrouter' }));
      overlaid[a] = await ask(a, { up: false, full: CODEX });              // edge: the world names a paid model for this voice
      otherOverlays[a] = {};
      // Exercise non-OpenRouter paid model names as world inputs too (even if absent from the route table).
      for (const model of [`openai/${catalogModelId('tier.balanced')}`, `anthropic/${catalogModelId('claude.flagship')}`, 'route:glm-openrouter', 'route:gemini-openrouter']) {
        writeFileSync(join(root, 'loop-agents', a, 'voice-model.json'), JSON.stringify({ model }));
        otherOverlays[a]![model] = await ask(a, { up: false, full: CODEX });
      }
    }
    for (const a of UNCHANGED) unchanged[a] = await ask(a, { up: false, full: CODEX });
    // One real mail to one of them while everything is out: one reply, made of facts.
    const asked: string[] = [];
    const card = { ...listCards(CARDS).cards[0]!, id: 'brd', address: 'BRD', name: 'BRD' };
    const memory = fileAgentMemory(root, 'brd', 'BRD');
    const said = await voiceAgent({ card, body: { observe: () => ({ kpi: 0, subjects: [], facts: ['nothing open'] }), plan: () => [], actions: {} },
      ports: { memory: fileAgentMemory(root, 'brd', 'BRD'), post: () => 1, beat: () => {}, llm: voice('brd', asked, { up: false, full: CODEX }) }, now: NOW, situation: 'quiet', primer: 'primer' },
    { id: 7, from: 'TC', body: 'status?', at: NOW.toISOString(), channel: 'mail', kind: 'question' });
    const facts = { folded: said.folded, model: said.model, reply: said.reply.slice(0, 200), paid: asked.filter(a => a.startsWith('openrouter/')).length };
    // thread() deliberately excludes folded turns from replay; inspect the durable mail record instead.
    const thread = readFileSync(join(memory.root, 'threads', 'mail.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { from: string; text: string; reply: string; folded?: boolean });
    ctx.recorder.event('voices-on-subscription', { open, out, overlaid, otherOverlays, unchanged, facts, asked, thread });
    const bad = (reason: string, d: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(d) });
    for (const a of FIFTEEN) {
      for (const [label, row] of Object.entries({ open: open[a]!, out: out[a]!, overlaid: overlaid[a]!, ...otherOverlays[a]! })) {
        if (forbidden(row.asked).length) return bad(`${a} ${label}: expected only subscription routes; observed forbidden calls`, { expected: [...subscriptions], observed: row.asked, forbidden: forbidden(row.asked) });
        if (label !== 'open' && row.answered !== null) return bad(`${a} ${label}: expected no answer with subscriptions out; observed answer`, row);
      }
      if (!open[a]!.answered || paid(open[a]!)) return bad(`${a}: no subscription answered`, open[a]);
      if (out[a]!.answered !== null || paid(out[a]!)) return bad(`${a}: a paid call was made`, out[a]);
      if (overlaid[a]!.answered !== null || paid(overlaid[a]!)) return bad(`${a}: a paid model named by the world was called`, overlaid[a]);
    }
    for (const a of UNCHANGED) if (!unchanged[a]!.answered?.startsWith('openrouter/')) return bad(`${a}: its last step changed`, unchanged[a]);
    if (!facts.folded || facts.model !== null || !facts.reply || facts.paid !== 0) return bad('the mail did not get one facts-only reply', facts);
    if (forbidden(asked).length) return bad('mail: expected only subscription routes; observed forbidden calls', { expected: [...subscriptions], observed: asked, forbidden: forbidden(asked) });
    if (thread.length !== 1 || thread[0]!.from !== 'TC' || thread[0]!.text !== 'status?' || !thread[0]!.folded || !said.reply.includes(thread[0]!.reply) || !said.reply.includes(kpiLine(card.kpi, 0)) || !said.reply.includes('대상 0: 없음') || said.actions.length || said.escalated || said.withheld)
      return bad('mail: expected one folded reply with observed KPI and empty subjects, no actions; observed', { thread, said });
    return { ok: true };
  } finally {
    for (const [k, v] of [['ELANOUS_STATE_DIR', saved.dir], ['ELANOUS_STATE_DIR_SOURCE', saved.source]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetExhaustedVoiceProviders(); rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'VOICES-ON-SUBSCRIPTION', title: 'Fifteen loop agents speak on subscriptions only; with every subscription out they answer with facts and pay nothing', run },
];

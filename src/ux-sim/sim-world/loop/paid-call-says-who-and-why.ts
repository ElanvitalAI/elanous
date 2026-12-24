// PAID-CALL-SAYS-WHO-AND-WHY — 12-23: 79 OpenRouter calls in one day left a row {provider, status, kind} and nothing else; who made
// them had to be worked out from the clock. Drives the real agentVoiceLlm → the real retry sender → the row the log store receives.
import { agentVoiceLlm, parseLoopVoice, resetExhaustedVoiceProviders, type RoleLlmDeps } from '../../../loop-agent/role-llm.js';
import { parseLlmCallOutcome } from '../../../oauth/overload-failover.js';
import { withLlmCallContext } from '../../../session-runtime/llm-call-gateway.js';
import { fetchApiWithRetry, setLlmCallOutcomeWriterForTesting } from '../../../session-runtime/retry-api.js';
import { createFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const URL = 'https://openrouter.sim/api/v1/chat/completions';
const KEY = 'sk-or-v1-0123456789abcdef0123456789abcdef0123456789abcdef';
const NOW = Date.parse('2026-12-23T23:18:55Z');
const ROUTES = {
  'codex-sub': { provider: 'codex', model: 'm-codex', accounts: ['acct-a'] },
  'agy-sub': { provider: 'agy', model: 'm-agy' },
  paid: { provider: 'openrouter', model: 'm-paid' },
};
const POLICY = parseLoopVoice({ subscription_full_at: 'L3', pay_sample_max_age_min: 45, failed_step_cooldown_min: 10,
  grades: { g: [{ route: 'codex-sub', pay: 'subscription_only' }, 'route:agy-sub', 'route:paid'] } });
type Row = { provider: string; status: number; kind: string; by?: string; why?: string; model?: string };

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Row[] = [];
  resetExhaustedVoiceProviders();
  setLlmCallOutcomeWriterForTesting(row => { rows.push(row); });
  const device = createFakeFetchDevice([{ url: URL, method: 'POST', response: () => new Response('ok', { status: 200 }) }]);
  const send = (model?: string) => fetchApiWithRetry(URL, { method: 'POST' },
    { provider: 'openrouter', errorPrefix: 'sim', maxAttempts: 1, ...(model ? { callContext: { model } } : {}) });
  try {
    const deps: RoleLlmDeps = {
      resolve: () => null,
      provider: (name, model) => ({ name, model }),
      stream: async (_m, o) => {
        if ((o.provider as { name: string }).name === 'agy') throw new Error(`agy: quota for person@sim.test, key ${KEY}, while asked «mail»`);
        // What streamLLM does with these options before the send.
        await withLlmCallContext({ requestedBy: String(o.usageSite), selectionSource: 'explicit', ...(typeof o.llmCallPassedOver === 'string' ? { passedOver: o.llmCallPassedOver } : {}) },
          () => send(String(o.model)));
        return 'answer';
      },
    };
    const { llm } = agentVoiceLlm({ id: 'sim-voice', voice: { role: 'coordinator', model: 'g' } }, { site: 'loop-agent:sim-voice' }, deps, POLICY, ROUTES,
      { sample: () => ({ levels: { 'acct-a': 'L3' }, at: new Date(NOW).toISOString() }), now: () => NOW, levelOrder: ['L0', 'L1', 'L2', 'L3'] });
    await llm!.complete('sys', 'mail');
    await withLlmCallContext({ requestedBy: 'picked-by-a-person', selectionSource: 'explicit' }, () => send('m-paid')); // edge: chosen, nothing passed over
    await send(); // edge: a caller that says nothing about itself
  } finally { device.restore(); setLlmCallOutcomeWriterForTesting(undefined); }
  ctx.recorder.event('paid-call-says-who-and-why', { rows });
  const bad = (reason: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(rows) });
  const [voice, picked, silent] = rows;
  if (!voice || !picked || !silent || rows.length !== 3) return bad('one row for each of the three calls expected');
  if (voice.by !== 'loop-agent:sim-voice' || voice.model !== 'm-paid') return bad('the row does not name the caller and the model');
  if (!voice.why?.includes('m-codex: skip subscription window full') || !voice.why.includes('m-agy: failed (quota-exceeded)')) return bad('the row does not say why each subscription was passed over');
  if (rows.some(r => [KEY, 'person@', '«mail»', 'acct-a'].some(x => JSON.stringify(r).includes(x)))) return bad('a key, an account or what was asked reached the row');
  if (picked.by !== 'picked-by-a-person' || !picked.why?.includes('picked this provider')) return bad('a chosen provider reads as a fallback');
  if (silent.by !== 'the caller did not say' || !silent.why) return bad('a silent caller left the row without a name');
  for (const r of rows) {
    const read = parseLlmCallOutcome({ category: 'llm.call', event: 'outcome', data: JSON.stringify(r) });
    if (JSON.stringify(read) !== JSON.stringify({ provider: 'openrouter', status: 200, kind: 'ok' })) return bad('overload failover no longer reads the row as before');
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PAID-CALL-SAYS-WHO-AND-WHY', title: 'Every OpenRouter call leaves who made it and why the subscriptions were passed over', run },
];

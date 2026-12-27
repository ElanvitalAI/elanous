import { fileURLToPath } from 'node:url';
import { debug } from '../../../debug/log.js';
import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import { getProviderForConfig } from '../../../llm.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider, type AcpCallMetrics } from '../../../llm/acp-llm/provider.js';
import { _setAcpLlmInnerProviderForTest } from '../../../llm/acp-llm/route.js';
import { catalogFamily, catalogRoute } from '../../../kit/resource-facts/llm-catalog.js';
import type { CoreTurnContext } from '../../../core-turn/types.js';
import type { LLMOpts, LLMProvider } from '../../../llm/types.js';
import type { UserConfig } from '../../../user-config/types.js';
import type { SimWorldScenario } from '../types.js';

const SCENE = 'CHOSEN-MODEL-IS-USED';
const CHOSEN = catalogFamily('claude').find((m) => m.label === 'Claude Sonnet 5.6')!.id;
const GEMINI = catalogRoute('gemini-carbon-high').modelId;
const LISTED = catalogRoute('gemini-neon-acp-medium').modelId;
const FAKE_SERVER = fileURLToPath(new URL('../../../../test/fixtures/fake-acp-llm-server.ts', import.meta.url));

function makePool(universeRoot: string, backend: 'claude' | 'agy', models: { availableModels: Array<{ modelId: string; name: string }>; currentModelId: string }): AcpLlmPool {
  return new AcpLlmPool({
    ...ACP_LLM_BACKENDS[backend],
    spec: async () => ({
      id: 'fake-acp-llm', label: 'Fake ACP server', command: process.execPath,
      args: [FAKE_SERVER], npmPackage: '', npmVersion: '', transport: 'acp',
    }),
  }, {
    policy: { ...defaultPoolPolicy(16 * 1024 ** 3), sessionOpenMs: 5_000, answerMs: 5_000 },
    cwd: universeRoot,
    env: {
      FAKE_ACP_LLM_FLAVOR: backend,
      FAKE_ACP_LLM_MODELS: JSON.stringify(models),
    },
    readRssMb: async () => 100,
  });
}

async function runPrompt(
  provider: ReturnType<typeof getProviderForConfig>,
  prompt: string,
  opts?: LLMOpts,
): Promise<string> {
  let out = '';
  for await (const ev of provider.streamChat!([{ role: 'user', content: prompt }], opts)) {
    if (ev.type === 'text') out += ev.delta;
  }
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE,
  title: 'The chosen model answers; when it cannot, only a person reading the turn is told, once per conversation',
  async run(ctx) {
    // The routing itself is under test, so the simulation's stand-in model must not answer first.
    // Every route below is given a fake server: no real model is ever asked.
    const modeBefore = process.env.ELANOUS_LLM_MODE;
    process.env.ELANOUS_LLM_MODE = 'real';
    try { return await scene(ctx); } finally {
      if (modeBefore === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = modeBefore;
    }
  },
}];

const scene: SimWorldScenario['run'] = async (ctx) => {
  const cfg = { llm: { provider: 'acp:claude', model: CHOSEN } } as UserConfig;

  // (1) Offered: backend offers the chosen model -> backend is asked for exactly that.
  const offeredPool = makePool(ctx.universeRoot, 'claude', {
    availableModels: [
      { modelId: 'opus', name: 'Opus' },
      { modelId: CHOSEN, name: 'Sonnet 5.6' },
    ],
    currentModelId: 'opus',
  });
  const offeredMetrics: AcpCallMetrics[] = [];
  _setAcpLlmInnerProviderForTest('claude', makeAcpLlmProvider('claude', {
    pool: offeredPool, installed: () => true, onMetrics: (m) => offeredMetrics.push(m),
  }));
  try {
    const provider = getProviderForConfig(cfg);
    if (provider.name !== 'acp:claude' || provider.defaultModel !== `claude:${CHOSEN}`) {
      return { ok: false, diff: `Expected acp:claude / claude:${CHOSEN}, got ${provider.name} / ${provider.defaultModel}` };
    }
    const reply = await runPrompt(provider, 'MARK:echo', { sessionId: `${SCENE}-offered-${ctx.seed}` });
    const metric = offeredMetrics.at(-1);
    const parsed = JSON.parse(reply) as { model?: string };
    ctx.recorder.event('chosen-model.offered', { replyModel: parsed.model ?? null, metricModel: metric?.model ?? null });
    if (parsed.model !== CHOSEN || metric?.model !== CHOSEN) {
      return { ok: false, diff: `Offered case mismatch: reply=${JSON.stringify(reply)}, metric.model=${metric?.model}` };
    }
  } finally {
    _setAcpLlmInnerProviderForTest('claude', null);
    await offeredPool.dispose();
  }

  // (2) The list does not hold it (claude-agent-acp 0.114 lists Sonnet 5.5 only): it is named when the session opens and answers.
  // Nothing is said, also when a conversation that ran on another model changes to it.
  const namedPool = makePool(ctx.universeRoot, 'claude', {
    availableModels: [{ modelId: 'sonnet', name: 'Sonnet 5.5' }, { modelId: 'opus', name: 'Opus' }],
    currentModelId: 'sonnet',
  });
  const namedMetrics: AcpCallMetrics[] = [];
  const named = makeAcpLlmProvider('claude', { pool: namedPool, installed: () => true, onMetrics: (m) => namedMetrics.push(m) });
  try {
    const turn = { sessionId: `${SCENE}-named-${ctx.seed}`, personReads: true };
    const before = await runPrompt(named, 'MARK:echo', { ...turn, model: 'claude:opus' });
    let after = '';
    const history = [{ role: 'user' as const, content: 'MARK:echo' }, { role: 'assistant' as const, content: before }, { role: 'user' as const, content: 'MARK:echo again' }];
    for await (const ev of named.streamChat!(history, { ...turn, model: `claude:${CHOSEN}` })) if (ev.type === 'text') after += ev.delta;
    const opened = (JSON.parse(after) as { meta?: { claudeCode?: { options?: { model?: string } } } }).meta?.claudeCode?.options?.model;
    ctx.recorder.event('chosen-model.named-at-open', { opened: opened ?? null, models: namedMetrics.map((m) => m.model) });
    if (opened !== CHOSEN || namedMetrics.at(-1)?.model !== CHOSEN) return { ok: false, diff: `Not named at open: ${after}` };
  } finally { await namedPool.dispose(); }

  // (3) A model that cannot be had: a person reading the turn is told once per conversation, and the record names the one that answered.
  // A mission of the fleet and a request through the relay get the model's words only, because a program reads those.
  const pool = makePool(ctx.universeRoot, 'agy', {
    availableModels: [{ modelId: LISTED, name: 'Listed Model' }],
    currentModelId: LISTED,
  });
  const metrics: AcpCallMetrics[] = [];
  const provider: LLMProvider = { ...makeAcpLlmProvider('agy', { pool, installed: () => true, onMetrics: (m) => metrics.push(m) }), defaultModel: `agy:${GEMINI}` };
  _setAcpLlmInnerProviderForTest('agy', provider); // a turn reads the model's name and picks the route again
  const turn = async (id: string, extra: Partial<CoreTurnContext>): Promise<string> => (await runCoreTurn({
    sessionId: `${SCENE}-${id}-${ctx.seed}`, userText: 'MARK:echo', messages: [{ role: 'user', content: 'MARK:echo' }], tools: [],
    dispatchTool: async () => ({}), signal: new AbortController().signal, initialProvider: provider, ...extra,
  }, { stallSeat: null })).finalText;
  const missionBefore = process.env.ELANOUS_MISSION_ID;
  try {
    const said = `${catalogFamily('gemini').find((m) => m.routes.some((r) => r.modelId === GEMINI))!.label} is not available right now, so Listed Model is answering.`;
    const person = await turn('person', { personReads: true });
    const personAgain = await turn('person', { personReads: true });
    const scheduled = await turn('scheduled', { personReads: true, turnOrigin: 'machine' });
    const fleet = await turn('fleet', {});
    const relay = await runPrompt(provider, 'MARK:echo', { sessionId: `${SCENE}-relay-${ctx.seed}`, model: `agy:${GEMINI}` });
    process.env.ELANOUS_MISSION_ID = SCENE;
    const mission = await turn('mission', { personReads: true });
    const callRows = debug.events(500).filter((e) => e.category === 'llm.acp' && e.event === 'call').slice(-6)
      .map((r) => (r.data as { model?: string } | undefined)?.model ?? null);
    ctx.recorder.event('chosen-model.not-offered', { person, personAgain, scheduled, fleet, relay, mission, models: metrics.map((m) => m.model), callRows });
    if (!person.startsWith(said) || !person.includes(`"model":"${LISTED}"`)) return { ok: false, diff: `A person was not told: ${person}` };
    for (const [who, text] of Object.entries({ personAgain, scheduled, fleet, relay, mission })) {
      if (!text.startsWith('{"pid":')) return { ok: false, diff: `${who} should get the answer only: ${text}` };
    }
    if (metrics.length !== 6 || [...metrics.map((m) => m.model), ...callRows].some((m) => m !== LISTED)) {
      return { ok: false, diff: `The record names another model: ${JSON.stringify({ metrics: metrics.map((m) => m.model), callRows })}` };
    }
  } finally {
    if (missionBefore === undefined) delete process.env.ELANOUS_MISSION_ID; else process.env.ELANOUS_MISSION_ID = missionBefore;
    _setAcpLlmInnerProviderForTest('agy', null);
    await pool.dispose();
  }

  return { ok: true };
};

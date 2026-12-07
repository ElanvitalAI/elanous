// LOOP-VOICE-MODEL (CEO 12-01 11:4x «루프 에이전트들의 지능은 지정 가능한가» ⊕ 11:5x «오히려 높은 지능 · terra 이상 · 유료 크레딧»):
// the voice chain = uses.yaml loop-voice (terra → Claude ACP opus → grok → OpenRouter GLM) · agent.yaml `voice.model: <route>`
// overrides it for that agent only (the policy chain follows). Expectations are literals, independent of the product code.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agentVoiceLlm, agentVoiceSteps, loopVoicePolicy, loopVoicePolicySteps, resetExhaustedVoiceProviders, voiceRouteChain, voiceStepSelect, voiceStepSkip, type LoopVoicePolicy, type RoleLlmDeps, type VoiceSample } from './role-llm.js';
import { currentCodexAccountOverride, effectiveCodexAccountName } from '../oauth/codex-account-override.js';
import { DEFAULT_LLM } from '../kit/resource-facts/defaults.js';
import { grokQuotaFromUsageSnapshot } from '../oauth/fallback-chain.js';
import { lintAgentYaml } from './v3/agent-yaml.js';

const ROUTES = {
  'terra-default': { provider: 'codex', model: 'm-terra' },
  'terra-team': { provider: 'codex', model: 'm-terra' },
  'claude-acp': { provider: 'claude', model: 'm-claude' },
  'grok': { provider: 'grok', model: 'm-grok' },
  'glm-openrouter': { provider: 'openrouter', model: 'm-or' },
};
const POLICY = ['route:terra-default', 'route:terra-team', 'route:claude-acp', 'route:grok', 'route:glm-openrouter'];
const REPO = resolve(import.meta.dir, '../..');

describe('loop voice model', () => {
  test('the shipped policy: terra first, then Claude ACP · grok · OpenRouter GLM (no luna)', () => {
    const steps = loopVoicePolicySteps();
    expect(steps[0]).toBe('route:terra-default');
    expect(steps).toContain('route:claude-acp');
    expect(steps.indexOf('route:grok')).toBeLessThan(steps.indexOf('route:glm-openrouter'));
    expect(steps.some(s => s.includes('luna'))).toBe(false);
  });

  test('no override → the policy chain · codex maps to openai-codex · unknown route dropped', () => {
    const c = voiceRouteChain(null, [...POLICY, 'route:nowhere'], ROUTES);
    expect(c.map(x => x.id)).toEqual(['terra-default', 'terra-team', 'claude-acp', 'grok', 'glm-openrouter']);
    expect(c[0]).toEqual({ id: 'terra-default', provider: 'openai-codex', model: 'm-terra', pay: null, accounts: [] });
  });

  test('override → that route first, the policy chain after (no duplicate)', () => {
    expect(voiceRouteChain('grok', POLICY, ROUTES).map(x => x.id)).toEqual(['grok', 'terra-default', 'terra-team', 'claude-acp', 'glm-openrouter']);
  });

  // LOOP-VOICE-GRADES (CEO 11:5x): each agent's grade resolves to these models on the shipped pack (literals).
  // route ids (the resource-facts route table names the model — RESOURCE-FACTS ratchet: no model literal in a test)
  // LLM-COST-DOWN (CEO 12-01 23:1x «상을 grok 구독, 중을 glm 구독, 하를 luna 로»)
  // LLM-HYDROGEN-SUB-FIRST (CEO 12-07 13:1x «agy 가 먼저 · 구독 먼저 → OpenRouter»): agy (gemini-acp) joins · OpenRouter routes last
  const SUPER = ['grok', 'glm-plan', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'];
  const HIGH = ['glm-plan', 'grok', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'];
  const BASE = ['luna-default@subscription_only', 'glm-plan', 'gemini-acp', 'glm-openrouter', 'luna-openrouter'];
  const SHIPPED: Record<string, string[]> = { guardian: SUPER, 'judge-butler': SUPER, 'review-loop': SUPER, brd: SUPER, cos: SUPER, dsp: SUPER,
    'train-manager': HIGH, 'release-rocket': HIGH, 'run-doctor': SUPER, 'rail-canary': BASE, admin: BASE, 'memory-steward': BASE };
  for (const [id, routeIds] of Object.entries(SHIPPED)) {
    test(`grade: ${id} resolves to ${routeIds.join(' → ')}`, () => {
      const pick = agentVoiceSteps(id, null, loopVoicePolicy());
      const chain = voiceRouteChain(null, pick.steps, DEFAULT_LLM.routes);
      expect(chain.map(r => (r.pay ? `${r.id}@${r.pay}` : r.id))).toEqual(routeIds);
      // each step runs the model its route fact names (read from the route table, never a copy here)
      for (const r of chain) expect(r.model).toBe(DEFAULT_LLM.routes[r.id]!.model);
    });
  }
  test('voice.model names a grade or a route; an unlisted agent gets the default steps', () => {
    const pol: LoopVoicePolicy = { steps: ['route:terra-default'], grades: { super: ['route:claude-acp'], base: ['route:grok'] }, agents: { guardian: 'super' }, condition: { fullAt: null, maxAgeMin: null } };
    expect(agentVoiceSteps('guardian', null, { ...pol })).toEqual({ grade: 'super', override: null, steps: ['route:claude-acp'] });
    expect(agentVoiceSteps('guardian', 'base', pol)).toEqual({ grade: 'base', override: 'base', steps: ['route:grok'] });
    expect(agentVoiceSteps('guardian', 'glm-openrouter', pol)).toEqual({ grade: null, override: 'glm-openrouter', steps: ['glm-openrouter', 'route:claude-acp'] });
    expect(agentVoiceSteps('brd', 'glm-openrouter', pol)).toEqual({ grade: null, override: 'glm-openrouter', steps: ['glm-openrouter', 'route:terra-default'] });
    expect(agentVoiceSteps('hand-steward', null, pol)).toEqual({ grade: null, override: null, steps: ['route:terra-default'] });
  });

  // GUARDIAN · JUDGE-BUTLER · DSP · COS keep their grade by default; the key can change any of them (one resolver, no per-agent TS).
  const POL: LoopVoicePolicy = { steps: POLICY, grades: {}, agents: {}, condition: { fullAt: null, maxAgeMin: null } };
  for (const id of ['guardian', 'judge-butler', 'dsp', 'cos']) {
    test(`${id}: default = policy terra · voice.model glm-openrouter → asked first`, async () => {
      const asked: string[] = [];
      const deps: RoleLlmDeps = {
        resolve: () => ({ provider: 'anthropic', model: 'role-default' }),
        provider: (name, model) => ({ name, model }),
        stream: async (_m, o) => { asked.push(String(o.model)); return 'ok'; },
      };
      const base = agentVoiceLlm({ id, voice: { role: 'coordinator' } }, { site: `loop-agent:${id}` }, deps, POL, ROUTES);
      expect(base.chain[0]!.id).toBe('terra-default');
      expect((await base.llm!.complete('s', 'u')).model).toBe('openai-codex/m-terra');
      const over = agentVoiceLlm({ id, voice: { role: 'coordinator', model: 'glm-openrouter' } }, { site: `loop-agent:${id}` }, deps, POL, ROUTES);
      expect(over.chain[0]!.id).toBe('glm-openrouter');
      expect((await over.llm!.complete('s', 'u')).model).toBe('openrouter/m-or');
      expect(asked).toEqual(['m-terra', 'm-or']);
    });
  }

  test('agent.yaml voice.model compiles into the agent (guardian · judge-butler)', () => {
    for (const id of ['guardian', 'judge-butler']) {
      const dir = join(REPO, 'graphs', 'loop-agents', id);
      const text = readFileSync(join(dir, 'agent.yaml'), 'utf8');
      const plain = lintAgentYaml(text, dir);
      expect(plain.compiled?.voice.model).toBeUndefined();
      const withModel = lintAgentYaml(text.replace(/^voice:([^\n]*)\n/m, 'voice:$1\n  model: claude-acp\n'), dir);
      expect(withModel.compiled?.voice.model).toBe('claude-acp');
    }
  });
});

// CEO 12-01 12:0x «codex 구독이 없을 때에만»: the super grade's subscription condition, on the guardian sample (literals).
describe('loop voice super grade — subscription condition', () => {
  const T: Record<string, { provider: string; model: string; accounts: string[] }> = {
    'terra-default': { provider: 'codex', model: 'm-terra', accounts: ['default'] },
    'terra-team': { provider: 'codex', model: 'm-terra', accounts: ['acct-b'] },
    'gemini-openrouter': { provider: 'openrouter', model: 'm-neon', accounts: ['default'] },
    'claude-acp': { provider: 'anthropic', model: 'm-opus', accounts: ['default'] },
  };
  const shipped = loopVoicePolicy();
  const pol: LoopVoicePolicy = { ...shipped, grades: { super: ['route:terra-default@subscription_only', 'route:terra-team@subscription_only', 'route:gemini-openrouter', 'route:claude-acp', 'route:terra-default@credits'] }, agents: { guardian: 'super' } };
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const run = async (levels: Record<string, string>, at: string | null, failModels: string[] = []) => {
    const asked: string[] = [];
    const deps: RoleLlmDeps = {
      resolve: () => null,
      provider: (name, model) => ({ name, model }),
      stream: async (_m, o) => { asked.push(String(o.model)); if (failModels.includes(String(o.model))) throw new Error('boom'); return 'ok'; },
    };
    const { llm } = agentVoiceLlm({ id: 'guardian', voice: { role: 'coordinator' } }, { site: 'loop-agent:guardian' }, deps, pol, T, { sample: () => ({ levels, at }), now: () => NOW });
    const out = await llm!.complete('s', 'u');
    return { model: out.model, asked };
  };
  test('the shipped policy states the condition (L3 · 30 min)', () => {
    expect(shipped.condition).toEqual({ fullAt: 'L3', maxAgeMin: 45 });
    expect(shipped.failedStepCooldownMin).toBe(10);
  });
  test('subscription window open → terra (subscription)', async () => {
    expect((await run({ default: 'L1', 'acct-b': 'L3' }, '2026-12-01T11:55:00Z')).model).toBe('openai-codex/m-terra');
  });
  test('every window full → neon', async () => {
    expect((await run({ default: 'L3', 'acct-b': 'L3' }, '2026-12-01T11:55:00Z')).model).toBe('openrouter/m-neon');
  });
  test('stale sample or no sample → the subscription steps are skipped → neon', async () => {
    expect((await run({ default: 'L0', 'acct-b': 'L0' }, '2026-12-01T10:00:00Z')).model).toBe('openrouter/m-neon');
    expect((await run({}, null)).model).toBe('openrouter/m-neon');
  });
  test('neon fails → opus', async () => {
    const r = await run({ default: 'L3', 'acct-b': 'L3' }, '2026-12-01T11:55:00Z', ['m-neon']);
    expect(r.model).toBe('anthropic/m-opus');
    expect(r.asked).toEqual(['m-neon', 'm-opus']);
  });
});

// CEO 12-01 23:2x «grok 은 80% 이상 못씁니다»: the super grade starts on grok · grok weekly 80 % used (the cap) → glm-plan answers
// (literals · the snapshot → quota cut is the resource-facts cap, 80).
describe('loop voice super grade — grok at its weekly cap', () => {
  const T: Record<string, { provider: string; model: string; accounts: string[] }> = {
    'grok': { provider: 'grok', model: 'm-grok', accounts: ['default'] },
    'glm-plan': { provider: 'zai', model: 'm-glm', accounts: ['plan-5h'] },
    'luna-openrouter': { provider: 'openrouter', model: 'm-luna', accounts: ['default'] },
  };
  const pol: LoopVoicePolicy = { ...loopVoicePolicy(), grades: { super: ['route:grok', 'route:glm-plan', 'route:luna-openrouter'] }, agents: { guardian: 'super' } };
  const run = async (usedPercent: number) => {
    const asked: string[] = [];
    const deps: RoleLlmDeps = { resolve: () => null, provider: (name, model) => ({ name, model }), stream: async (_m, o) => { asked.push(String(o.model)); return 'ok'; } };
    const grokQuota = grokQuotaFromUsageSnapshot({ windows: [{ kind: 'weekly', remainingPercent: 100 - usedPercent }] });
    const { llm } = agentVoiceLlm({ id: 'guardian', voice: { role: 'coordinator' } }, { site: 'loop-agent:guardian' }, deps, pol, T, { sample: () => ({ levels: {}, at: null, grokQuota }), now: () => 0 });
    return { quota: grokQuota, model: (await llm!.complete('s', 'u')).model, asked };
  };
  test('grok 79 % used → grok answers', async () => {
    expect(await run(79)).toEqual({ quota: 'usable', model: 'grok/m-grok', asked: ['m-grok'] });
  });
  test('grok 80 % used → grok skipped · glm-plan answers', async () => {
    expect(await run(80)).toEqual({ quota: 'exhausted', model: 'zai/m-glm', asked: ['m-glm'] });
  });
});

// LLM-HYDROGEN-SUB-FIRST (CEO 12-07 13:1x «구독 먼저 → 구독이 pace 상 막힌 몫만 OpenRouter»): review-loop · brd · steward-mail (COS) no
// longer pin luna-openrouter in agent.yaml voice.model (was CEO 12-01 23:3x) — they ride their super grade, where OpenRouter is the
// last stage (mix.yaml pacing.prepaid_last) · literals.
test('super agents ride the super grade (no OpenRouter pin): grok → glm-plan → gemini-acp → OpenRouter last', () => {
  for (const id of ['review-loop', 'brd', 'steward-mail']) {
    const dir = join(REPO, 'graphs', 'loop-agents', id);
    const model = lintAgentYaml(readFileSync(join(dir, 'agent.yaml'), 'utf8'), dir).compiled?.voice.model;
    expect(model ?? null).toBeNull();
    const agent = id === 'steward-mail' ? 'cos' : id;
    expect(agentVoiceSteps(agent, model ?? null, loopVoicePolicy()).steps).toEqual(['route:grok', 'route:glm-plan', 'route:gemini-acp', 'route:glm-openrouter', 'route:luna-openrouter']);
  }
});

describe('VOICE-PAY-ROUTE-WIRE — account env override & real credits_first payment wiring', () => {
  const ROUTES = {
    'terra-a': { provider: 'codex', model: 'm-terra', accounts: ['acct-a'] },
    'terra-b': { provider: 'codex', model: 'm-terra', accounts: ['acct-b'] },
    'terra-pool': { provider: 'codex', model: 'm-terra', accounts: ['acct-a', 'acct-b'] },
    'gemini-openrouter': { provider: 'openrouter', model: 'm-neon', accounts: ['default'] },
    'claude-acp': { provider: 'anthropic', model: 'm-opus', accounts: ['default'] },
  };
  const shipped = loopVoicePolicy();
  const pol: LoopVoicePolicy = {
    ...shipped,
    grades: {
      super: [
        'route:terra-a@subscription_only',
        'route:terra-b@subscription_only',
        'route:gemini-openrouter',
        'route:claude-acp',
        'route:terra-pool@credits',
      ],
    },
    agents: { guardian: 'super' },
  };
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  const FRESH = '2026-12-01T11:55:00Z';

  const invoke = async (sample: VoiceSample, fail?: (call: { model: string; account: string | undefined }) => boolean) => {
    resetExhaustedVoiceProviders();
    const providerAccounts: Array<{ provider: string; model: string; account: string | undefined }> = [];
    const streamCalls: Array<{ model: string; account: string | undefined; effective: string | undefined }> = [];
    const savedEnv = process.env.ELANOUS_CODEX_ACCOUNT;
    delete process.env.ELANOUS_CODEX_ACCOUNT;
    try {
      const deps: RoleLlmDeps = {
        resolve: () => null,
        provider: (name, model) => {
          providerAccounts.push({ provider: name, model, account: currentCodexAccountOverride() });
          return { name, model, account: currentCodexAccountOverride() };
        },
        stream: async (_m, o) => {
          const call = { model: String(o.model), account: currentCodexAccountOverride(), effective: effectiveCodexAccountName() };
          streamCalls.push(call);
          if (fail?.(call)) throw new Error(`fail:${call.model}:${call.account ?? 'none'}`);
          return `ok:${call.model}:${call.account ?? 'none'}`;
        },
      };
      const { llm } = agentVoiceLlm(
        { id: 'guardian', voice: { role: 'coordinator' } },
        { site: 'loop-agent:guardian' },
        deps,
        pol,
        ROUTES,
        { sample: () => sample, now: () => NOW },
      );
      const out = await llm!.complete('sys', 'user');
      return { out, providerAccounts, streamCalls };
    } finally {
      if (savedEnv === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT;
      else process.env.ELANOUS_CODEX_ACCOUNT = savedEnv;
    }
  };

  test('open subscription window on 2nd account pins that subscription account env in both provider and stream', async () => {
    const r = await invoke({ levels: { 'acct-a': 'L3', 'acct-b': 'L1' }, at: FRESH });
    expect(r.out.model).toBe('openai-codex/m-terra');
    expect(r.streamCalls).toEqual([{ model: 'm-terra', account: 'acct-b', effective: 'acct-b' }]);
    expect(r.providerAccounts[0]).toEqual({ provider: 'openai-codex', model: 'm-terra', account: 'acct-b' });
    // Override is strictly scoped to the call and does not leak afterwards.
    expect(currentCodexAccountOverride()).toBeUndefined();
  });

  test('L3 full across all subscription accounts skips terra and actually calls neon without codex account override', async () => {
    const r = await invoke({ levels: { 'acct-a': 'L3', 'acct-b': 'L3' }, at: FRESH });
    expect(r.out.model).toBe('openrouter/m-neon');
    expect(r.streamCalls).toEqual([{ model: 'm-neon', account: undefined, effective: undefined }]);
  });

  test('two subscription accounts sharing provider/model are NOT collapsed — failing acct-a falls through to acct-b', async () => {
    const r = await invoke(
      { levels: { 'acct-a': 'L1', 'acct-b': 'L1' }, at: FRESH },
      (c) => c.account === 'acct-a',
    );
    expect(r.out.model).toBe('openai-codex/m-terra');
    expect(r.streamCalls).toEqual([
      { model: 'm-terra', account: 'acct-a', effective: 'acct-a' },
      { model: 'm-terra', account: 'acct-b', effective: 'acct-b' },
    ]);
  });

  test('pay:credits selects earliest-expiring eligible L3 credit account and pins it when neon + opus fail', async () => {
    const dayAfter = (days: number) => new Date(NOW + days * 86_400_000).toISOString().slice(0, 10);
    const r = await invoke(
      {
        levels: { 'acct-a': 'L3', 'acct-b': 'L3' },
        at: FRESH,
        credits: {
          'acct-a': { level: 'L3', creditFloor: 5, creditBalance: 50, dailyCreditBudget: 20, creditSpentToday: 2, expiry: dayAfter(30) },
          'acct-b': { level: 'L3', creditFloor: 5, creditBalance: 30, dailyCreditBudget: 20, creditSpentToday: 2, expiry: dayAfter(9) },
        },
      },
      (c) => c.model === 'm-neon' || c.model === 'm-opus',
    );
    expect(r.out.model).toBe('openai-codex/m-terra');
    expect(r.streamCalls).toEqual([
      { model: 'm-neon', account: undefined, effective: undefined },
      { model: 'm-opus', account: undefined, effective: undefined },
      { model: 'm-terra', account: 'acct-b', effective: 'acct-b' },
    ]);
  });

  test('pay:credits fails closed when window is not full, credits denied, below floor, over daily budget, or sample stale', () => {
    const step = { id: 'terra-pool', provider: 'openai-codex', model: 'm-terra', pay: 'credits' as const, accounts: ['acct-a'] };
    const levels = ['L0', 'L1', 'L2', 'L3'];
    // Window not full (L1) -> must skip (never spend subscription window)
    expect(voiceStepSkip(step, shipped.condition, { levels: { 'acct-a': 'L1' }, at: FRESH }, NOW, levels)).toContain('window not full');
    // Credits denied
    expect(voiceStepSkip(step, shipped.condition, { levels: { 'acct-a': 'L3' }, at: FRESH, credits: { 'acct-a': { level: 'L3', creditsDenied: true } } }, NOW, levels)).toContain('credits denied');
    // Balance at/below floor
    expect(voiceStepSkip(step, shipped.condition, { levels: { 'acct-a': 'L3' }, at: FRESH, credits: { 'acct-a': { level: 'L3', creditFloor: 10, creditBalance: 10 } } }, NOW, levels)).toContain('floor');
    // Daily budget exhausted
    expect(voiceStepSkip(step, shipped.condition, { levels: { 'acct-a': 'L3' }, at: FRESH, credits: { 'acct-a': { level: 'L3', dailyCreditBudget: 5, creditSpentToday: 5 } } }, NOW, levels)).toContain('daily budget');
    // Stale sample
    expect(voiceStepSkip(step, shipped.condition, { levels: { 'acct-a': 'L3' }, at: '2026-12-01T10:00:00Z' }, NOW, levels)).toContain('min old');
    // Eligible -> selects acct-a
    expect(voiceStepSelect(step, shipped.condition, { levels: { 'acct-a': 'L3' }, at: FRESH, credits: { 'acct-a': { level: 'L3', creditFloor: 5, creditBalance: 25, dailyCreditBudget: 10, creditSpentToday: 1 } } }, NOW, levels)).toEqual({ ok: true, account: 'acct-a' });
  });
});

describe('ELAN-BRAIN-ROUTE-COOLDOWN — a failed brain step is parked, not banned for the process', () => {
  test('codex fails once → claude answers (trail says why) · after the cooldown codex is asked first again', async () => {
    resetExhaustedVoiceProviders();
    const ROUTES = {
      'terra-a': { provider: 'codex', model: 'm-terra', accounts: ['acct-a'] },
      'claude-acp': { provider: 'claude', model: 'm-opus', accounts: ['default'] },
    };
    const pol: LoopVoicePolicy = { ...loopVoicePolicy(), grades: { 'brain-high': ['route:terra-a@subscription_only', 'route:claude-acp'] }, agents: {}, failedStepCooldownMin: 10 };
    let now = Date.parse('2026-12-03T09:12:00Z');
    let codexDown = true;
    const asked: string[] = [];
    const deps: RoleLlmDeps = {
      resolve: () => null,
      provider: (name, model) => ({ name, model }),
      stream: async (_m, o) => {
        const m = String(o.model); asked.push(m);
        if (m === 'm-terra' && codexDown) throw new Error('timeout');
        return `ok:${m}`;
      },
    };
    const { llm } = agentVoiceLlm({ id: 'dsp', voice: { role: 'coordinator', model: 'brain-high' } }, { site: 'loop-agent:dsp:brain' }, deps, pol, ROUTES,
      { sample: () => ({ levels: { 'acct-a': 'L0' }, at: new Date(now - 60_000).toISOString() }), now: () => now });
    const first = await llm!.complete('S', 'U');
    expect(first.model).toBe('claude/m-opus');
    expect(first.trail).toEqual(['openai-codex/m-terra: failed timeout']);
    codexDown = false;
    now += 60_000;   // inside the cooldown: parked, claude answers without asking codex
    const second = await llm!.complete('S', 'U');
    expect(second.model).toBe('claude/m-opus');
    expect(asked).toEqual(['m-terra', 'm-opus', 'm-opus']);
    now += 10 * 60_000;   // after it (uses.yaml failed_step_cooldown_min 10): the grade's own order again
    const third = await llm!.complete('S', 'U');
    expect(third.model).toBe('openai-codex/m-terra');
    expect(third.trail).toBeUndefined();
    resetExhaustedVoiceProviders();
  });

  test('a guardian sample 37 min old (inside levels.state_max_age_min 45) still lets the subscription step run — the 11:28Z live case', async () => {
    resetExhaustedVoiceProviders();
    const ROUTES = { 'terra-a': { provider: 'codex', model: 'm-terra', accounts: ['acct-a'] } };
    const shipped = loopVoicePolicy();
    const pol: LoopVoicePolicy = { ...shipped, grades: { 'brain-high': ['route:terra-a@subscription_only'] }, agents: {} };
    const now = Date.parse('2026-12-03T11:28:00Z');
    const deps: RoleLlmDeps = { resolve: () => null, provider: (n, m) => ({ n, m }), stream: async (_m, o) => `ok:${String(o.model)}` };
    const { llm } = agentVoiceLlm({ id: 'guardian', voice: { role: 'coordinator', model: 'brain-high' } }, { site: 'loop-agent:guardian:brain' }, deps, pol, ROUTES,
      { sample: () => ({ levels: { 'acct-a': 'L0' }, at: '2026-12-03T10:50:47Z' }), now: () => now });
    expect((await llm!.complete('S', 'U')).model).toBe('openai-codex/m-terra');
    resetExhaustedVoiceProviders();
  });
});

// SIM — FLEET-CAPSULE-MIX (대표 12-06 12:4x «GLM 구독을 놀리고 있다 — GLM 으로도 구현 많이» ⊕ 13:2x «상황을 보며 루브릭으로»).
// The fleet capsule's brain on a permanent host is drawn from the mix.yaml row (base × pace rubric) among the declared payers —
// no longer codex by default. Scenes over the SHIPPED fleet-conductor.yaml with fake ports (llm pick · brain door) — literals only:
//   ① capsule → GLM (zai drawn first · window open · the host can think) → the brain env, no codex pin
//   ② GLM window exhausted (the route refuses zai) → the next payer (codex pin) · the reason is kept
//   ③ the host's brain door holds GLM there (no key on that host) → codex · ④ codex drawn first → codex pin
//   ⑤ spot host → OpenRouter by secret lease (the draw is not consulted) · ⑥ a payer outside `payers` is never used
//   ⑦ `llm pick --provider zai` answers with the zai plan account and the runtime provider glm (was «no step on zai»)
// Live by default — no shadow stage.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../resource-facts/llm-accounts.js';
import { decideLlmAccounts, resetLlmDecisionCache } from '../resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../resource-facts/llm-pack.js';
import { accountPinFor, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type CapsuleBrain, type CapsuleDraw, type ConductorDeps, type ConductorPorts, type GoalRow } from './graph-nodes.js';
import { mkdirSync, writeFileSync as writeFile } from 'node:fs';
import { pickLlm, remoteMirrorHome, type PickInput } from '../resource-facts/llm-pick.js';

const policy = loadFleetConductorPolicy();
const acc = policy.placement.account;
type P = Parameters<typeof accountPinFor>[2];
const pick = (o: { zai?: 'open' | 'full' } = {}): P => (provider) => provider === 'zai'
  ? (o.zai === 'full'
    ? { verdict: 'refused', provider: 'zai', account: null, model: null, why: 'zai:plan-5h at cap 95%' }
    : { verdict: 'subscription', provider: 'zai', account: 'plan-5h', model: 'glm-5.3', runtimeProvider: 'glm', alias: 'glm', why: 'zai plan-5h 12%' })
  : provider === 'openrouter'
    ? { verdict: 'credits', provider: 'openrouter', account: 'default', model: 'z-ai/glm-5.3', why: 'openrouter credits' }
    : { verdict: 'subscription', provider: 'openai-codex', account: 'third', model: 'gpt-6.1-terra', why: 'codex third 11%' };
const draw = (order: string[], held: string | null = null): CapsuleDraw => ({ order, hostRefusal: () => held });

describe('FLEET-CAPSULE-MIX — the shipped policy', () => {
  test('placement.account.mix reads hand-medium among codex, zai and grok · the brain env names', () => {
    expect(acc.mix).toEqual({ use: 'hand-medium', payers: ['openai-codex', 'zai', 'grok'], providerEnv: 'ELANOUS_LLM_PROVIDER', modelEnv: 'ELANOUS_LLM_MODEL', brainRole: 'hand-medium' });
    expect(acc.provider).toBe('openai-codex');
  });
});

describe('FLEET-CAPSULE-MIX — scenes', () => {
  test('① zai drawn first · window open · host can think → GLM brain env, no codex pin', () => {
    expect(accountPinFor(false, acc, pick(), draw(['zai', 'openai-codex']))).toEqual({
      account: null, why: 'mix hand-medium → zai glm-5.3 · zai plan-5h 12%', env: { ELANOUS_LLM_PROVIDER: 'glm', ELANOUS_LLM_MODEL: 'glm-5.3' }, brain: { route: 'glm', payer: 'zai' } });
  });
  test('② GLM window exhausted → the codex pin, with the reason', () => {
    expect(accountPinFor(false, acc, pick({ zai: 'full' }), draw(['zai', 'openai-codex']))).toEqual({
      account: 'third', why: 'mix hand-medium → openai-codex · codex third 11%' });
    // the rubric already dropped zai (at_cap weight 0 → not drawn): codex only
    expect(accountPinFor(false, acc, pick({ zai: 'full' }), draw(['openai-codex']))).toEqual({ account: 'third', why: 'mix hand-medium → openai-codex · codex third 11%' });
    // every drawn payer refused → the codex pin with every reason
    expect(accountPinFor(false, acc, pick({ zai: 'full' }), draw(['zai']))).toEqual({ account: 'third', why: 'zai: zai:plan-5h at cap 95% → codex third 11%' });
  });
  test('③ the host cannot think with GLM (brain door hold) → codex', () => {
    expect(accountPinFor(false, acc, pick(), draw(['zai', 'openai-codex'], 'auth: not signed in on hand-x'))).toEqual({
      account: 'third', why: 'mix hand-medium → openai-codex · codex third 11%' });
  });
  test('④ codex drawn first → the codex pin', () => {
    expect(accountPinFor(false, acc, pick(), draw(['openai-codex', 'zai']))).toEqual({ account: 'third', why: 'mix hand-medium → openai-codex · codex third 11%' });
  });
  test('⑤ spot host → OpenRouter brain env (secret lease) · the draw is never consulted', () => {
    // HQ-ACP-RELAY (WORKER-UNIFY §20): no relay serving → the OpenRouter pin alone, with the reason
    expect(accountPinFor(true, acc, pick(), draw(['zai']))).toEqual({
      account: null, why: 'preemptible host · openrouter z-ai/glm-5.3 · openrouter credits · HQ relay not used: no relay facts', env: { ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'z-ai/glm-5.3' } });
    // relay serving → brain hq:<backend>, OpenRouter as the fallback model — still no draw
    expect(accountPinFor(true, acc, pick(), draw(['zai']), { url: 'http://100.64.0.9:7841', backend: 'claude', why: 'up' }).env).toEqual({
      ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_BRAIN_RELAY_URL: 'http://100.64.0.9:7841', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'z-ai/glm-5.3' });
  });
  test('⑥ a payer outside mix.payers (unlisted) is skipped · no draw = the codex pin as before', () => {
    expect(accountPinFor(false, acc, pick(), draw(['unlisted', 'zai']))).toMatchObject({ env: { ELANOUS_LLM_PROVIDER: 'glm' } });
    expect(accountPinFor(false, acc, pick())).toEqual({ account: 'third', why: 'codex third 11%' });
  });
});

describe('⑦ llm pick by payer — `--provider zai` reaches the GLM plan', () => {
  const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
  const saved: Record<string, string | undefined> = {};
  let dir = '';
  beforeAll(() => {
    for (const k of ENV) saved[k] = process.env[k];
    dir = mkdtempSync(join(tmpdir(), 'capsule-mix-'));
    writeFileSync(join(dir, 'pack.yaml'), llmAccountsViewYaml());
    process.env.LLM_ACCOUNT_POLICY_PACK = join(dir, 'pack.yaml'); process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(dir, 'overlay.yaml');
    process.env.RESOURCE_FACTS_LEDGER = join(dir, 'events.jsonl'); process.env.ELANOUS_STATE_DIR = join(dir, 'state');
    resetLlmAccountPackCache(); resetLlmDecisionCache();
  });
  afterAll(() => {
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    resetLlmAccountPackCache(); resetLlmDecisionCache();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = (provider: string | null): PickInput => ({
    use: 'implement', tier: 'medium', provider, account: null, host: null, phase: 'subscription',
    decision: decideLlmAccounts({ loaded: loadLlmAccountPack(), state: null, events: [], now: new Date('2026-12-06T04:00:00Z') }),
    order: [{ alias: 'terra', provider: 'openai-codex', model: 'gpt-6.1-terra', pays: 'subscription', runtime: null },
      { alias: 'glm', provider: 'glm', model: 'glm-5.3', pays: 'subscription', runtime: null, payer: 'zai' }],
    homes: () => ({ homes: [], mismatched: [] }), signals: () => [], remoteHome: (_p, a) => remoteMirrorHome(a), pace: {},
  });
  test('provider zai → the glm step, judged on the zai plan account · runtime provider glm', () => {
    const r = pickLlm(base('zai'));
    expect([r.verdict === 'refused', r.provider, r.account, r.runtimeProvider, r.model, r.alias]).toEqual([false, 'zai', 'plan-5h', 'glm', 'glm-5.3', 'glm']);
  });
  test('provider glm (the runtime name) still finds the same step', () => {
    expect(pickLlm(base('glm')).model).toBe('glm-5.3');
  });
});

describe('⑧ place → harvest: each capsule result on a mix-drawn brain reaches the host\'s brain door', () => {
  test('the batch carries the brain · a failed capsule reports its error · a codex batch reports nothing', () => {
    // Placement opens the launch hold database two levels above the conductor ledger.
    const state = mkdtempSync(join(tmpdir(), 'capsule-mix-place-'));
    const root = join(state, 'fleet', 'conductor');
    try {
      const NOW = new Date('2026-12-06T05:00:00Z');
      const goal = (id: string): GoalRow => ({ id, version: '0.4.7', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: `${id} works`,
        route: 'goal', why: 'small', status: 'verified', attempts: 0, at: NOW.toISOString(), triedHosts: [], goal: `${id} goal`, brain: 'template' });
      mkdirSync(root, { recursive: true });
      writeFile(join(root, 'ledger.json'), JSON.stringify({ goals: { 'G-1': goal('G-1'), 'G-2': goal('G-2') }, batches: {}, pregates: {} }));
      const reports: Array<{ host: string; brain: CapsuleBrain; ok: boolean; error?: string }> = [];
      const launches: Array<{ host: string; env: Record<string, string> }> = [];
      let reply: string | null = null;
      const ports: ConductorPorts = {
        boards: () => ['0.4.7'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
        hosts: (purpose) => (purpose === 'ta-launch' ? ['hand-a', 'hand-b'] : []),
        accountPin: (host) => accountPinFor(false, acc, pick(), draw(host === 'hand-a' ? ['zai'] : ['openai-codex'])),
        brainReport: (host, brain, r) => { reports.push({ host, brain, ok: r.ok, ...(r.ok ? {} : { error: r.error }) }); },
        launch: (host, _b, _g, env) => { launches.push({ host, env: { ...env } }); return { ok: true, detail: 'launched' }; },
        readBatch: () => reply,
        pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
      };
      const d: ConductorDeps = { now: NOW, dir: root, runId: 'sim', policy: { ...policy, placement: { ...policy.placement, batchGoalsUnmeasured: 1 } }, ports };
      nodePlace(d);
      expect(launches).toEqual([{ host: 'hand-a', env: { ELANOUS_LLM_PROVIDER: 'glm', ELANOUS_LLM_MODEL: 'glm-5.3' } }, { host: 'hand-b', env: { ELANOUS_CODEX_ACCOUNT: 'third' } }]);
      const batches = Object.values(readLedger(d).batches);
      expect(batches.map(b => [b.host, b.brain ?? null])).toEqual([['hand-a', { route: 'glm', payer: 'zai' }], ['hand-b', null]]);
      reply = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G-1', state: 'failed', summary: 'glm: 401 Unauthorized — no API key' }] })}`;
      nodeHarvest({ ...d, now: new Date(NOW.getTime() + 60_000) });
      expect(reports).toEqual([{ host: 'hand-a', brain: { route: 'glm', payer: 'zai' }, ok: false, error: 'glm: 401 Unauthorized — no API key' }]);
    } finally { rmSync(state, { recursive: true, force: true }); }
  });
});

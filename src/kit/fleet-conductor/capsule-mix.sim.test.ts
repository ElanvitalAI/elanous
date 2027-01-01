// SIM — the capsule pin and its way back: a spot's relay / OpenRouter pin · `llm pick --provider zai` · place → harvest → brain door.
// Who thinks (CAPSULE-BRAIN-BY-DOOR) is proven in mission-brain.sim.test.ts.
// Live by default — no shadow stage.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../resource-facts/llm-accounts.js';
import { decideLlmAccounts, resetLlmDecisionCache } from '../resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../resource-facts/llm-pack.js';
import { accountPinFor, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type CapsuleBrain, type ConductorDeps, type ConductorPorts, type GoalRow } from './graph-nodes.js';
import type { MissionBrain } from './mission-brain.js';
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
const brain = (route: string, payer: string, account: string | null = null, next: string[] = []): MissionBrain =>
  ({ door: 'native', agent: payer, route, payer, model: null, account, pace: 0.4, why: 'sim', next });

test('⑤ spot host → OpenRouter brain env (secret lease), or the relay session alone: a spare that costs credits is not named to it', () => {
  expect(accountPinFor(true, acc, pick())).toEqual({
    account: null, why: 'preemptible host · openrouter z-ai/glm-5.3 · openrouter credits · HQ relay not used: no relay facts', env: { ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'z-ai/glm-5.3' } });
  expect(accountPinFor(true, acc, pick(), { url: 'http://100.64.0.9:7841', backend: 'claude', why: 'up' }).env).toEqual({
    ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_BRAIN_RELAY_URL: 'http://100.64.0.9:7841' });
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
  test('the batch carries the brain · a failed capsule reports its error · a brain the worker moved on to is reported as itself', () => {
    // Placement opens the launch hold database two levels above the conductor ledger.
    const state = mkdtempSync(join(tmpdir(), 'capsule-mix-place-'));
    const root = join(state, 'fleet', 'conductor');
    const savedState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = state;
    try {
      const NOW = new Date('2026-12-06T05:00:00Z');
      const goal = (id: string): GoalRow => ({ id, version: '0.4.7', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: `${id} works`,
        route: 'goal', why: 'small', status: 'verified', attempts: 0, at: NOW.toISOString(), triedHosts: [], goal: `${id} goal`, brain: 'template' });
      mkdirSync(root, { recursive: true });
      writeFile(join(root, 'ledger.json'), JSON.stringify({ goals: { 'G-1': goal('G-1'), 'G-2': goal('G-2') }, batches: {}, pregates: {} }));
      const reports: Array<{ host: string; brain: CapsuleBrain; ok: boolean; error?: string }> = [];
      const launches: Array<{ host: string; env: Record<string, string> }> = [];
      const ladders: unknown[] = [];
      let reply: string | null = null;
      const worked: unknown[] = [];
      const ports: ConductorPorts = {
        boards: () => ['0.4.7'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null,
        hosts: (purpose) => (purpose === 'ta-launch' ? ['hand-a', 'hand-b'] : []),
        accountPin: (host) => accountPinFor(false, acc, pick(), undefined, host === 'hand-a' ? brain('glm', 'zai', null, ['grok']) : brain('terra-third', 'codex', 'third')),
        brainReport: (host, brain, r) => { reports.push({ host, brain, ok: r.ok, ...(r.ok ? {} : { error: r.error }) }); },
        brainWorked: (_h, brain, r) => { worked.push([brain.route, r.ok]); },
        launch: (host, _b, g, env) => { launches.push({ host, env: { ...env } }); ladders.push(g[0]!.brains); return { ok: true, detail: 'launched' }; },
        readBatch: (host) => host === 'hand-a' ? reply : null,
        pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prView: () => null, prReady: () => true, mail: () => false,
      };
      const d: ConductorDeps = { now: NOW, dir: root, runId: 'sim', policy: { ...policy, placement: { ...policy.placement, batchGoalsUnmeasured: 1 } }, ports };
      nodePlace(d);
      expect(launches).toEqual([{ host: 'hand-a', env: { ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1', ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_PROVIDER: 'glm', ELANOUS_LLM_MODEL: 'glm-5.4' } },
        { host: 'hand-b', env: { ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_CAPSULE_RELAY: '1', ELANOUS_CODEX_ACCOUNT: 'third', ELANOUS_PAID_FALLBACK: '0', ELANOUS_LLM_PROVIDER: 'openai-codex', ELANOUS_LLM_MODEL: 'gpt-6.1-terra' } }]);
      expect(ladders).toEqual([['glm', 'grok'], ['terra-third']]);
      const batches = Object.values(readLedger(d).batches);
      expect(batches.map(b => [b.host, b.brain ?? null])).toEqual([['hand-a', { route: 'glm', payer: 'zai' }], ['hand-b', { route: 'terra-third', payer: 'codex', account: 'third' }]]);
      expect(batches.map(b => [b.brainWhy, b.brainPace])).toEqual([['sim', 0.4], ['sim', 0.4]]);
      const placed = readFileSync(join(root, 'ledger.json'), 'utf8');
      reply = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G-1', state: 'failed', selectedBrain: { name: 'grok' }, summary: '401 Unauthorized — no API key' }] })}`;
      nodeHarvest({ ...d, now: new Date(NOW.getTime() + 60_000) });
      expect(reports).toMatchObject([{ host: 'hand-a', brain: { route: 'grok', payer: 'grok' }, ok: false, error: '401 Unauthorized — no API key' }]);
      expect(worked).toEqual([['grok', false]]);
      // the success rate: only a brain the receipt names and the catalog knows — a fixture brain or no receipt counts for nobody
      // BRAIN-SUCCESS-IS-A-RESULT: and an end without a PR, a commit or evidence is no success (12-23: «ended» counted, so agy stood at 100 of 100)
      const PR = `CHILD_RESULT G-1 pr=7 head=${'a'.repeat(40)}`;
      for (const [selectedBrain, want, summary] of [[{ name: 'glm' }, [['glm', true]], PR], [{ name: 'glm' }, [['glm', false]], 'done'], [{ name: 'fixture' }, [], PR], [undefined, [], PR]] as const) {
        worked.length = 0;
        writeFile(join(root, 'ledger.json'), placed);
        reply = `batch\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'G-1', state: 'done', selectedBrain, summary }] })}`;
        nodeHarvest({ ...d, now: new Date(NOW.getTime() + 60_000) });
        expect(worked).toEqual([...want]);
      }
    } finally {
      if (savedState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedState;
      rmSync(state, { recursive: true, force: true });
    }
  });
});

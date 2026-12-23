// SIM pack runner — SPOT-IMPLEMENT-ROLE (src/ux-sim/sim-world/fleet/spot-implement-role.ts) over the REAL guardian-spot-workers graph and
// the REAL fleet-conductor node bodies · pack/expect registration · the pure pin and proof rules. Literal expectations (OPS-RULES 11).
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { accountPinFor, loadFleetConductorPolicy, preemptiblePin } from '../kit/fleet-conductor/graph-nodes';
import { simWorldScenarios } from '../ux-sim/sim-world/fleet/spot-implement-role';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types';
import { demandExtra, loadSpotPolicy, passedEnvelopes } from './spot-workers';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

for (const s of simWorldScenarios) {
  test(`${s.id} → green`, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'spot-impl-sim-')); dirs.push(universeRoot);
    const ctx = { world: 'fleet', scenarioId: s.id, seed: 1, engine: 'graph', universeRoot, recorder: { event: () => {}, step: () => {} }, random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await s.run(ctx)).toEqual({ ok: true });
  }, 60_000);
}

test('pack yaml ⊕ expect fragment list the scene green', () => {
  const pack = parse(readFileSync('src/ux-sim/worlds/packs/fleet/spot-implement-role.yaml', 'utf8')) as { world: string; scenarios: { id: string; module: string }[] };
  expect([pack.world, pack.scenarios.map(r => r.id)]).toEqual(['fleet', ['SPOT-IMPLEMENT-ROLE']]);
  const exp = JSON.parse(readFileSync('src/ux-sim/worlds/expect/fleet/spot-implement-role.json', 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(Object.entries(exp.entries).map(([k, v]) => `${k}=${v.expect}`)).toEqual(['fleet/SPOT-IMPLEMENT-ROLE=green']);
});

test('policies: impl stage on · hand gated by proof, thinks through the HQ relay with no paid key · the preemptible brain env names', () => {
  const sp = loadSpotPolicy();
  expect([sp.onboard.registerRoles, sp.onboard.hand, sp.demand.stages.find(s => s.stage === 'impl')?.on]).toEqual([['gate', 'test', 'hand'], { role: 'hand', proofDir: 'hand-proof', secretLeases: [], relayLeases: ['brain-relay'] }, true]);
  expect(loadFleetConductorPolicy().placement.account).toMatchObject({ env: 'ELANOUS_CODEX_ACCOUNT', use: 'implement', provider: 'openai-codex',
    // HQ-ACP-RELAY (WORKER-UNIFY §20): the spot brain is a session HQ holds · OpenRouter is the fallback (and the brain when no relay serves)
    preemptible: { provider: 'acp-hq-relay', fallbackProvider: 'openrouter', providerEnv: 'ELANOUS_LLM_PROVIDER', modelEnv: 'ELANOUS_LLM_MODEL' } });
});

test('pin: a preemptible host never gets the codex pin · a refused or unsafe pick = no env', () => {
  const acc = loadFleetConductorPolicy().placement.account;
  const asked: string[] = [];
  const pick = (provider: string) => { asked.push(provider); return { verdict: 'credits', provider, account: 'sim-or-acct', model: 'vendor/sim-or-model', why: 'x' }; };
  expect(accountPinFor(true, acc, pick)).toEqual({ account: null, why: 'preemptible host · openrouter vendor/sim-or-model · x · HQ relay not used: no relay facts', env: { ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'vendor/sim-or-model' } });
  expect(accountPinFor(false, acc, pick)).toEqual({ account: 'sim-or-acct', why: 'x' });
  expect(asked).toEqual(['openrouter', 'openai-codex']);
  const pe = { provider: 'openrouter', providerEnv: 'ELANOUS_LLM_PROVIDER', modelEnv: 'ELANOUS_LLM_MODEL' };
  expect(preemptiblePin({ verdict: 'refused', provider: 'openrouter', model: 'vendor/sim-or-model', why: 'credits off' }, pe)).toEqual({ account: null, why: 'preemptible host · openrouter: credits off' });
  expect(preemptiblePin({ verdict: 'credits', provider: 'openrouter', model: 'a b;rm', why: 'y' }, pe)).toEqual({ account: null, why: 'preemptible host · openrouter: y' });
});

test('proof: only a done envelope with a PR counts', () => {
  const out = (envs: unknown[]) => `noise\n${JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: envs })}`;
  expect(passedEnvelopes(out([{ id: 'A', state: 'done', summary: 'CHILD_RESULT A pr=12 head=abc' }, { id: 'B', state: 'failed', summary: 'CHILD_RESULT B pr=13' },
    { id: 'C', state: 'done', summary: 'graph pr-opened · pr https://github.com/o/r/pull/14' }, { id: 'D', state: 'done', summary: 'CHILD_RESULT D pr=none' }]))).toEqual([
    { id: 'A', state: 'done', pr: 12 }, { id: 'C', state: 'done', pr: 14 }]);
  expect(passedEnvelopes('not a batch')).toEqual([]);
});

test('implementation stage local deficit limits spot demand', () => {
  const p = loadSpotPolicy();
  expect(demandExtra({ stages: { impl: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 5 } } } }, p)).toMatchObject({ extra: 3, stageLocal: true });
});

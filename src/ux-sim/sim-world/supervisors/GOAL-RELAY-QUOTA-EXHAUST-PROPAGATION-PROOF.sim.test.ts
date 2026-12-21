import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { livePacing, livePayerCurve, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { resolveDefaultProvider } from '../../../llm.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { relayBodyEnv } from '../../../llm/brain-relay/body-door.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { testFakeLlmProvider } from '../../fake-llm.js';

const pack = resolve('graphs/policies/llm');

test('HQ exhaustion reaches a warm process on its next admission, including a longer reset', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-propagation-'));
  const { ELANOUS_STATE_DIR, LLM_ACCOUNT_POLICY_PACK } = process.env;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.LLM_ACCOUNT_POLICY_PACK = pack;
  try {
    const { policy } = loadRelayPolicy(join(pack, 'mix.yaml'));
    const brain = policy.backends[policy.order[0]!]!;
    const now = Date.now();
    const reader = new RelayAdmission(policy, { now: () => now,
      payerFactor: payer => livePacing(now)?.factors[payer] ?? null });
    expect(reader.check(brain.id)).toBeNull();
    expect(livePayerCurve(brain.payer, now)).toBe(1);
    // Hold the reader clock fixed. Only the HQ process can invalidate its own memo.
    const report = (until: number) => execFileSync(process.execPath, ['-e', `
      import { RelayAdmission } from './src/llm/brain-relay/admission.ts';
      import { liveRelayPolicy } from './src/llm/brain-relay/policy.ts';
      import { recordRelayQuota } from './src/kit/resource-facts/llm-mix.ts';
      const { policy } = liveRelayPolicy();
      new RelayAdmission(policy, { reportQuota: recordRelayQuota })
        .exhaust(policy.order[0], new Date(${until}).toISOString());
    `], { env: { ELANOUS_STATE_DIR: root, LLM_ACCOUNT_POLICY_PACK: pack, NODE_ENV: 'test' } });
    const reset = now + 1; // Both deadlines fall inside the original memo window.
    report(reset);
    expect(reader.check(brain.id)?.refusal).toBe('payer-at-cap');
    expect(livePayerCurve(brain.payer, now)).toBe(0);
    report(reset + 1);
    expect(livePacing(now)?.factors[brain.payer]).toBe(0);
    expect(livePayerCurve(brain.payer, reset)).toBe(0);
    expect(livePayerCurve(brain.payer, reset + 1)).toBe(1);
  } finally {
    for (const [k, v] of Object.entries({ ELANOUS_STATE_DIR, LLM_ACCOUNT_POLICY_PACK })) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    resetLivePacing();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a policy reload cannot reopen a payer through a new alias, even without the disk reader', async () => {
  const { policy } = loadRelayPolicy(join(pack, 'mix.yaml'));
  const brain = policy.backends[policy.order[0]!]!;
  const other = Object.values(policy.backends).find(b => b.enabled && b.payer !== brain.payer)!;
  let time = Date.now();
  const reset = time + policy.cooldownSec * 1000;
  const admission = new RelayAdmission(policy, { now: () => time });
  admission.exhaust(brain.id, new Date(reset).toISOString());
  admission.exhaust(brain.id, new Date(reset - 1).toISOString());
  const alias = { ...brain, id: brain.id + '-new' };
  const reassigned = { ...brain, payer: other.payer };
  admission.setPolicy({ ...policy, backends: { ...policy.backends, [brain.id]: reassigned, [alias.id]: alias } });
  time = reset - 1;
  expect(admission.check(other.id)).toBeNull();
  expect(admission.check(brain.id)).toBeNull();
  expect(await admission.admit(alias.id, 'repair')).toMatchObject({ ok: false, refusal: 'cooling-down' });
  expect(admission.snapshot().find(b => b.backend === alias.id)?.coolingDownSec).toBe(1);
  time = reset;
  expect(admission.check(alias.id)).toBeNull();
});

test('repair capsules keep the fake provider in test, simulation and explicit fake mode', async () => {
  const { policy } = loadRelayPolicy(join(pack, 'mix.yaml'));
  const brain = policy.backends[policy.order[0]!]!;
  const pin = relayBodyEnv({ policy, kind: 'spot-capsule', onHq: false, hasToken: true,
    url: 'https://relay.invalid', priorModel: brain.route }).env;
  expect(pin.ELANOUS_LLM_MODEL).toBe('hq:' + brain.id);
  const keys = ['NODE_ENV', 'ELANOUS_SIM_UNIVERSE', 'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_UX_SIM_RUN_ID'];
  const saved = keys.map(k => process.env[k]);
  try {
    for (const mode of [{ NODE_ENV: 'test' }, { ELANOUS_SIM_UNIVERSE: '1' }, { ELANOUS_LLM_MODE: 'fake' }]) {
      for (const k of keys) delete process.env[k];
      Object.assign(process.env, mode);
      for (const state of ['open', 'closed']) {
        const provider = resolveDefaultProvider(pin.ELANOUS_LLM_MODEL);
        expect(provider).toBe(testFakeLlmProvider);
        const reply = provider.chat([{ role: 'user', content: 'Repair ' + state + ' PR' }]);
        expect((await reply.next()).done).toBe(false);
        await reply.return();
      }
    }
  } finally {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
  }
});

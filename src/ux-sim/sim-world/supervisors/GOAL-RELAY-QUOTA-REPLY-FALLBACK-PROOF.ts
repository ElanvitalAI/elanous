import { mkdirSync } from 'node:fs';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { join, resolve } from 'node:path';
import { livePacing, livePayerCurve, recordRelayQuota, resetLivePacing } from '../../../kit/resource-facts/llm-mix.js';
import { resolveDefaultProvider } from '../../../llm.js';
import { ACP_LLM_BACKENDS } from '../../../llm/acp-llm/backends.js';
import { AcpLlmPool, defaultPoolPolicy } from '../../../llm/acp-llm/pool.js';
import { makeAcpLlmProvider } from '../../../llm/acp-llm/provider.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { relayBodyEnv } from '../../../llm/brain-relay/body-door.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { liveRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler, type RelayAuditRow } from '../../../llm/brain-relay/server.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm/types.js';
import { implementAbortClass } from '../../../self-implement/implement-budget.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF',
  title: 'Relayed agy quota reply falls back to pinned fallback brain and marks pool exhausted until reset',
  async run(ctx) {
    _resetRelayClientForTest();
    const stateRoot = join(ctx.universeRoot, 'relay-quota-state');
    mkdirSync(stateRoot, { recursive: true });
    const saved = {
      ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
      ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE,
      LLM_ACCOUNT_POLICY_PACK: process.env.LLM_ACCOUNT_POLICY_PACK,
      ELANOUS_LLM_MODE: process.env.ELANOUS_LLM_MODE,
      ELANOUS_SIM_UNIVERSE: process.env.ELANOUS_SIM_UNIVERSE,
      ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL,
    };
    process.env.ELANOUS_STATE_DIR = stateRoot;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    process.env.LLM_ACCOUNT_POLICY_PACK = resolve('graphs/policies/llm');

    const profile = {
      ...ACP_LLM_BACKENDS.agy,
      spec: async () => ({
        id: 'fake-acp-llm',
        label: 'synthetic ACP',
        command: process.execPath,
        args: [resolve('test/fixtures/fake-acp-llm-server.ts')],
        npmPackage: '',
        npmVersion: '',
        transport: 'acp' as const,
      }),
    };
    const pool = new AcpLlmPool(profile, { cwd: stateRoot, policy: defaultPoolPolicy(), readRssMb: async () => 0 });
    try {
      const upstream = makeAcpLlmProvider('agy', { pool, installed: () => true });
      const policy = { ...liveRelayPolicy().policy, order: ['agy', 'spare'] };
      policy.backends = { ...policy.backends, spare: { ...policy.backends.agy!, id: 'spare', payer: 'spare' } };

      const pin = relayBodyEnv({
        policy,
        kind: 'spot-capsule',
        onHq: false,
        hasToken: true,
        url: 'http://localhost',
        priorModel: 'fixture/repair',
      }).env;
      if (pin.ELANOUS_LLM_MODEL !== 'hq:agy') {
        const reason = `Expected ELANOUS_LLM_MODEL=hq:agy, got ${pin.ELANOUS_LLM_MODEL}`;
        return simWorldFailure(reason, reason);
      }

      // E2: test / sim universes and explicit --fake-llm still pin the fake provider
      delete process.env.ELANOUS_LLM_MODE;
      process.env.ELANOUS_SIM_UNIVERSE = '1';
      const resolvedNoFake = resolveDefaultProvider(pin.ELANOUS_LLM_MODEL).name;
      delete process.env.ELANOUS_SIM_UNIVERSE;
      process.env.ELANOUS_LLM_MODE = 'fake';
      const resolvedFallback = resolveDefaultProvider(pin.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL).name;
      if (resolvedNoFake !== 'test-fake-llm' || resolvedFallback !== 'test-fake-llm') {
        return { ok: false, reason: 'E2 fake provider pinning failed', diff: JSON.stringify({ resolvedNoFake, resolvedFallback }) };
      }

      // E2: exercise CLI boot, not just the provider resolver. Each child gets an
      // isolated home, an HQ relay pin, and no inherited sim/fake-mode stamps.
      for (const kind of ['fake-flag', 'test-universe'] as const) {
        const home = join(stateRoot, kind);
        mkdirSync(home, { recursive: true });
        const env = { PATH: process.env.PATH, NODE_ENV: 'production' as const, HOME: home, ELANOUS_STATE_DIR: join(home, '.elanous'),
          ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODEL: 'hq:agy',
          ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:1' };
        const args = kind === 'fake-flag' ? ['--fake-llm'] : [`--test=${join(home, 'test')}`];
        const cli = spawnElanousSync([...args, 'llm', '--json', 'test provider'],
          { stateDir: env.ELANOUS_STATE_DIR, env, encoding: 'utf8', timeout: 20_000 });
        let provider: unknown;
        try { provider = JSON.parse(String(cli.stdout)).provider; } catch { /* report raw output below */ }
        if (cli.status !== 0 || provider !== 'test-fake-llm') {
          return { ok: false, reason: `E2 ${kind} CLI did not select test-fake-llm`,
            diff: JSON.stringify({ status: cli.status, provider, stdout: cli.stdout, stderr: cli.stderr, error: String(cli.error ?? '') }) };
        }
      }

      // E2: a real-mode environment must be overridden by the explicit flag;
      // a test-universe default alone cannot make this check pass.
      {
        const home = join(stateRoot, 'fake-flag-overrides-real');
        mkdirSync(home, { recursive: true });
        const stateDir = join(home, '.elanous');
        const env = { PATH: process.env.PATH, NODE_ENV: 'production' as const, HOME: home, ELANOUS_STATE_DIR: stateDir,
          ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODEL: 'hq:agy',
          ELANOUS_LLM_MODE: 'real', ELANOUS_BRAIN_RELAY_URL: 'http://127.0.0.1:1' };
        const cli = spawnElanousSync(['--fake-llm', 'llm', '--json', 'test provider'],
          { stateDir, env, encoding: 'utf8', timeout: 20_000 });
        let provider: unknown;
        try { provider = JSON.parse(String(cli.stdout)).provider; } catch { /* include output in failure */ }
        if (cli.status !== 0 || provider !== 'test-fake-llm') {
          const reason = `E2 expected --fake-llm to override real mode with test-fake-llm, observed status ${cli.status} provider ${String(provider)}`;
          return simWorldFailure(reason, `${reason}\n${JSON.stringify({ stdout: cli.stdout, stderr: cli.stderr, error: String(cli.error ?? '') })}`);
        }
      }

      let time = Date.now();
      const reset = time + 177 * 60_000;
      const now = () => time;
      const audit: RelayAuditRow[] = [];
      const auditCount = () => audit.length;
      const admission = new RelayAdmission(policy, { now, reportQuota: recordRelayQuota });
      const models: string[] = [];
      const fallback: LLMProvider = {
        name: 'fixture',
        defaultModel: 'repair',
        available: () => true,
        async *chat() {},
        async *streamChat(_messages, opts) {
          models.push(opts!.model!);
          yield { type: 'tool_call', id: 'inspect', name: 'RunShell', args: { command: 'git status' } };
        },
      };
      const relay = makeBrainRelayHandler({
        policy: () => policy,
        admission,
        now,
        token: () => 'fixture',
        tailnetPeer: () => '127.0.0.1',
        refOf: backend => ({ ref: backend, provider: backend }),
        next: tried => {
          const id = policy.order.find(x => !tried.some(y => y.id === x));
          return id ? { id, why: 'door order' } : null;
        },
        provider: ref => ref === 'agy' ? upstream : fallback,
        endSession: () => 0,
        record: row => audit.push(row),
      });
      const body = (id: string, hasFallback = true) => makeHqRelayProvider('agy', {
        url: () => pin.ELANOUS_BRAIN_RELAY_URL,
        token: () => 'fixture',
        capsuleBase: () => id,
        log: () => {},
        fetch: (async (url, init) => relay.handle(new Request(url, init))) as typeof fetch,
        fallback: async () => hasFallback ? { provider: fallback, model: pin.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL! } : null,
        mayPay: () => true,
      });

      async function turn(client: LLMProvider, content: string) {
        const events: LLMStreamEvent[] = [];
        for await (const event of client.streamChat!([{ role: 'user', content }])) events.push(event);
        return events;
      }

      // C1 + U1: synthetic capsule turn with agy brain hits MARK:quota-reply, falls back to pinned fallback brain, marks pool exhausted
      const first = body('first');
      const firstEvents = await turn(first, 'Repair open PR MARK:quota-reply');
      if (!firstEvents.some(e => e.type === 'tool_call' && e.name === 'RunShell')) {
        const reason = `C1 expected fallback RunShell tool call, observed ${JSON.stringify(firstEvents)}`;
        return simWorldFailure(reason, reason);
      }
      if (auditCount() !== 1 || audit[0]!.backend !== 'agy' || audit[0]!.outcome !== 'error' || audit[0]!.code !== 'quota') {
        return { ok: false, reason: 'C1 relay audit did not record agy quota error', diff: JSON.stringify(audit) };
      }

      // Sticky repair brain: second turn on same capsule goes straight to fallback without hitting relay again
      const secondEvents = await turn(first, 'Check PR state');
      if (!secondEvents.some(e => e.type === 'tool_call' && e.name === 'RunShell') || models.length !== 2 || auditCount() !== 1) {
        return { ok: false, reason: 'C1 sticky fallback brain did not hold', diff: JSON.stringify({ models, auditLen: auditCount() }) };
      }

      // Shared payer reset: exhausted before reset, sibling routable, spare used for another capsule
      time = reset - 1;
      const payerFactorBefore = livePacing(time)?.factors[policy.backends.agy!.payer];
      const payerCurveBefore = livePayerCurve(policy.backends.agy!.payer, time);
      const siblingCurveBefore = livePayerCurve('agy', time);
      if (payerFactorBefore !== 0 || payerCurveBefore !== 0 || siblingCurveBefore <= 0) {
        return { ok: false, reason: 'C1 payer exhaustion window mismatch', diff: JSON.stringify({ payerFactorBefore, payerCurveBefore, siblingCurveBefore }) };
      }

      await turn(body('second'), 'Check closed PR');
      if (audit.at(-1)?.backend !== 'spare') {
        const reason = `C1 second capsule did not route to spare, got ${audit.at(-1)?.backend}`;
        return simWorldFailure(reason, reason);
      }

      time = reset;
      if (livePayerCurve('agy', time) !== 1 || admission.check('agy') !== null) {
        return simWorldFailure('C1 agy did not reopen at reset', 'C1 agy did not reopen at reset');
      }
      const postResetEvents = await turn(first, 'Continue');
      if (!postResetEvents.some(e => e.type === 'tool_call' && e.name === 'RunShell') || auditCount() !== 2) {
        return { ok: false, reason: 'C1 post-reset turn mismatch', diff: JSON.stringify({ postResetEvents, auditLen: auditCount() }) };
      }

      const failure = await turn(body('third', false), 'Repair MARK:quota-reply').catch(String);
      if (typeof failure !== 'string' || !failure.includes('brain-call-failed (quota)') || implementAbortClass(failure) !== 'brain-call-failed') {
        return { ok: false, reason: 'C1 no-fallback quota failure mismatch', diff: JSON.stringify({ failure }) };
      }

      // C1: do not supply a fallback dependency: the real default must read
      // the model pinned by the body door, and pass that model to the provider.
      time = Date.now();
      resetLivePacing();
      process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL = pin.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL;
      let selected: { provider: string; model: string } | undefined;
      const defaultRelay = makeBrainRelayHandler({
        policy: () => policy,
        admission: new RelayAdmission(policy, { now, reportQuota: recordRelayQuota }),
        now, token: () => 'fixture', tailnetPeer: () => '127.0.0.1',
        refOf: backend => ({ ref: backend, provider: backend }),
        next: () => ({ id: 'agy', why: 'fixture' }),
        provider: () => upstream, endSession: () => 0, record: () => {},
      });
      const defaultBody = makeHqRelayProvider('agy', {
        url: () => pin.ELANOUS_BRAIN_RELAY_URL,
        token: () => 'fixture',
        capsuleBase: () => 'default-fallback',
        log: () => {},
        fetch: (async (url, init) => defaultRelay.handle(new Request(url, init))) as typeof fetch,
        mayPay: () => true,
      });
      const defaultEvents: LLMStreamEvent[] = [];
      for await (const event of defaultBody.streamChat!([{ role: 'user', content: 'Repair MARK:quota-reply' }], {
        onResolvedProvider: (provider, model) => { selected = { provider, model }; },
      })) defaultEvents.push(event);
      if (selected?.provider !== 'test-fake-llm' || selected.model !== pin.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL) {
        const reason = `C1 expected default fallback test-fake-llm ${pin.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL}, observed ${JSON.stringify(selected ?? null)}`;
        return simWorldFailure(reason, `${reason}\n${JSON.stringify(defaultEvents)}`);
      }

      ctx.recorder.event('relay-quota-reply-fallback', {
        models,
        auditCount: auditCount(),
        auditCodes: audit.map(a => `${a.backend}:${a.outcome}:${a.code}`),
        abortClass: implementAbortClass(failure),
      });
      return { ok: true };
    } finally {
      await pool.dispose();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetLivePacing();
    }
  },
}];

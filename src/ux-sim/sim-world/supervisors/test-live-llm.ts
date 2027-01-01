import assert from 'node:assert/strict';
import { join } from 'node:path';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import { testLiveOption, type TestLiveFixture } from '../../../cli/test-live-llm.js';
import type { SimWorldScenario } from '../types.js';

async function launch(scene: string) {
  const { streamLLM, streamLLMWithTools, getProvider } = await import('../../../llm.js');
  const { getElanousConfigDir } = await import('../../../elanous-config-dir.js');
  const root = join(process.env.HOME!, 'isolated');
  const limits = { maxCalls: 2, maxTokens: 100, maxWallMs: scene === 'wall' ? 250 : 10000 };
  let dispatched = 0, aborted = false;
  const fixture: TestLiveFixture = {
    limits,
    resolve: step => ({
      name: step.provider, defaultModel: step.model, available: () => true,
      async *chat() { throw new Error('expected metered stream'); },
      async *streamChat(_, opts) {
        dispatched++;
        assert.equal(opts?.model, step.model);
        assert.equal(opts?.subscriptionOnly, true);
        assert.ok(opts.maxTokens! < limits.maxTokens);
        if (scene === 'wall') {
          opts.signal!.addEventListener('abort', () => { aborted = true; });
          await new Promise(() => {});
        }
        yield { type: 'text', delta: 'subscription reply' };
        yield { type: 'usage', usage: { inputTokens: 8, cacheReadInputTokens: 2, outputTokens: scene === 'tokens' ? 40 : 5 } };
      },
    }),
  };
  if (scene === 'prod') {
    process.argv.push(testLiveOption.flag);
    assert.throws(() => applyCliUniverseFlags(fixture), /test-live-llm-requires-test-universe/);
    return;
  }
  process.argv.push('--test=' + root, '--real-llm');
  if (scene === 'tokens') process.env[testLiveOption.env] = '1';
  else if (scene !== 'off') process.argv.push(testLiveOption.flag);
  applyCliUniverseFlags(fixture);
  assert.equal(getElanousConfigDir(), root);
  assert.equal(process.env.ELANOUS_STATE_DIR, root);
  assert.equal(process.env.ELANOUS_STATE_DIR_SOURCE, 'test');
  assert.equal(process.env.ELANOUS_LLM_MODE, 'fake');
  assert.ok(!process.argv.includes(testLiveOption.flag) && !process.env[testLiveOption.env]);
  const messages = [{ role: 'user' as const, content: 'hello' }];
  const turn = () => streamLLM(messages, () => {});
  if (scene === 'off') {
    assert.equal(await turn(), 'offline');
    assert.equal(dispatched, 0);
    return;
  }
  if (scene !== 'wall') assert.equal(await turn(), 'subscription reply');
  if (scene === 'calls') {
    assert.equal(await streamLLMWithTools(messages, {
      onText() {}, async dispatchTool() { throw new Error('unexpected tool'); },
    }, {}), 'subscription reply');
  }
  const reason = scene === 'wall' ? 'max-wall-time' : scene === 'calls' ? 'max-calls' : 'max-tokens';
  const calls = scene === 'wall' ? 1 : 2;
  await assert.rejects(turn(), error => {
    const { receipt } = error as { receipt: { reason: string; calls: number; tokens: number; wallMs: number } };
    assert.equal(receipt.reason, reason);
    assert.equal(receipt.calls, calls);
    if (scene === 'wall') assert.ok(aborted && receipt.wallMs >= limits.maxWallMs);
    else assert.equal(receipt.tokens, scene === 'tokens' ? 100 : 30);
    console.log(JSON.stringify(receipt));
    return true;
  });
  await assert.rejects(getProvider().chat(messages).next(), new RegExp(reason));
  assert.equal(dispatched, calls);
}

/** The host's own ledger, the choice of the login and its refusal are the real ones; only the ban and the brain's answer are made up. */
async function ban(scene: string) {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const { buildOverrideSet } = await import('../../../kit/resource-facts/llm-override.js');
  const { loadLlmAccountPack } = await import('../../../kit/resource-facts/llm-accounts.js');
  const { resourceLedgerPath } = await import('../../../resource-ledger/resource-ledger.js');
  const { resolveCodexAccountForRun } = await import('../../../oauth/codex-account-store.js');
  if (scene === 'banned') {
    const made = buildOverrideSet({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: 'made-up ban' }, loadLlmAccountPack().pack!.overrides.defaultHours, []);
    assert.ok('event' in made);
    const file = resourceLedgerPath(join(process.env.HOME!, '.elanous'));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(made.event) + '\n');
  }
  let answered = 0;
  process.argv.push('--test=' + join(process.env.HOME!, 'isolated'), testLiveOption.flag);
  applyCliUniverseFlags({ resolve: step => ({
    name: step.provider, defaultModel: step.model, available: () => true,
    async *chat() { throw new Error('expected metered stream'); },
    async *streamChat() {
      assert.equal(resolveCodexAccountForRun().name, 'default');
      answered++;
      yield { type: 'text', delta: 'subscription reply' };
    },
  }) });
  const { streamLLM } = await import('../../../llm.js');
  const turn = streamLLM([{ role: 'user', content: 'hello' }], () => {});
  if (scene === 'banned') await assert.rejects(turn, /Codex account refused: default — this host's ban: .*made-up ban/);
  else assert.equal(await turn, 'subscription reply');
  assert.equal(answered, scene === 'banned' ? 0 : 1);
}

if (import.meta.main) {
  const scene = process.argv.pop()!;
  await (scene.endsWith('banned') ? ban(scene) : launch(scene));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ['GOAL-TEST-UNIVERSE-LLM-LIVE-SWITCH-PROOF', 'off calls prod'],
  ['TEST-LIVE-LLM-TOKEN-BOUNDARY', 'tokens'],
  ['TEST-LIVE-LLM-STALLED-STREAM', 'wall'],
  ['TEST-LIVE-LLM-KEEPS-THE-HOST-BAN', 'unbanned banned'],
].map(([id, cases]) => ({
  id: id!, title: 'Test subscription routing and budget: ' + cases,
  async run(ctx) {
    for (const scene of cases!.split(' ')) {
      const child = Bun.spawnSync([process.execPath, import.meta.path, scene], {
        // Under the test runner no host ledger is read, so the two scenes of the ban run without its mark, in a home of their own.
        env: { HOME: join(ctx.universeRoot, scene), ...(scene.endsWith('banned') ? {} : { NODE_ENV: 'test' }), ELANOUS_TEST_FAKE_LLM_RESPONSE: 'offline' },
        timeout: 20000, stdout: 'pipe', stderr: 'pipe',
      });
      ctx.recorder.event('subscription-turn', { scene, receipt: child.stdout.toString().trim() });
      if (child.exitCode !== 0) return { ok: false as const, diff: scene + ': ' + child.stderr.toString() };
    }
    return { ok: true as const };
  },
}));

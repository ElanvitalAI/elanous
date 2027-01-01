import { GLM_MODEL, GLM_OPENROUTER_MODEL } from '../kit/resource-facts/glm-model.js';
import { resolveAcpBinPath } from '../acp/client.js';
import { resolveModelAlias } from '../intelligence-map/model-alias.js';
import { describe, expect, spyOn, test, afterAll } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProvider, getProviderForConfig, streamLLM } from '../llm.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { debug } from '../debug/log.js';
import { buildDefaultSelfImplementSeams, planDevPipeline } from './dev-pipeline.js';
import { clearLaunchRoleLlmOverrides, getUserConfig, parseSubscriptionReviewerSpec, setUserConfigOverlay } from '../user-config.js';
import { parseReviewResult, renderReview } from '../agent-substrate/pr-reviewer.js';
import { defaultLlmPolicy, validateLlmPolicy } from '../policy/llm-policy.js';
import { grokQuotaFromUsageSnapshot } from '../oauth/fallback-chain.js';
import { resolveRoleProviderChain, type ChainCandidate } from './role-provider-chain.js';
import {
  classifyReviewProviderFailure, buildReviewProviderAttempts, planReviewProviderAttempts, noUsableReviewProviderError, defaultReviewFallbackModel, runReviewWithFallback,
  type ReviewFallbackObservation, subscriptionReviewerSpawn, runSubscriptionReviewer,
  subscriptionReviewerAvailability, parseTeamclaudeStatusJson, parseTeamclaudeBaseUrl, isGlmReviewModel, replacementForGlmReviewer,
} from './review-provider-fallback.js';

// #38463(SIM-FAKE-LLM-REGISTRY) 이후 시험 우주(bun test)의 getProvider 는 test-fake-llm 로 매핑되어
// 이 파일의 12 기대값이 main 에서 빨갛다(JUD #88170 실측). 이 파일은 provider 라우팅(glm→openrouter 등)을
// 문면으로 검증하므로 «fixture 리터럴 고정» 대신 파일 단위로 real 모드를 고정·복원한다(생산 코드 불별).
const __originalLlmMode = process.env.ELANOUS_LLM_MODE;
process.env.ELANOUS_LLM_MODE = 'real'; // fixture 상수가 모듈 평가 시점에 getProvider 를 부르므로 여기서 고정.
afterAll(() => { if (__originalLlmMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = __originalLlmMode; });

const A = { model: 'gpt-5.6-sol', provider: getProvider('gpt-5.6-sol')!, label: 'codex' };
const B = { model: 'grok-4', provider: getProvider('grok-4')!, label: 'grok' };
const C = { model: 'claude-opus', provider: getProvider('claude-opus')!, label: 'claude' };

test('GLM cannot be selected as primary or fallback reviewer', () => {
  const glm = { model: `z-ai/${GLM_MODEL}`, label: 'glm' };
  expect(() => buildReviewProviderAttempts(glm, [B])).toThrow('GLM review is prohibited');
  expect(buildReviewProviderAttempts(A, [glm, B]).map((attempt) => attempt.model)).toEqual([A.model, B.model]);
});

test('REVIEW-GLM-INHERITED-SKIP: a GLM review role moves to a non-GLM reviewer instead of failing the run', () => {
  expect(replacementForGlmReviewer(GLM_OPENROUTER_MODEL, [])).toBe('gpt-6.1-terra');
  expect(replacementForGlmReviewer('glm', [`z-ai/${GLM_MODEL}`, 'grok-4'])).toBe('grok-4');
  expect(replacementForGlmReviewer('gpt-6.1-terra', ['grok-4'])).toBeUndefined();
  const replaced = replacementForGlmReviewer(`z-ai/${GLM_MODEL}`, [])!;
  expect(isGlmReviewModel(replaced)).toBe(false);
  expect(buildReviewProviderAttempts({ model: replaced, label: 'primary' }, [B]).map((a) => a.model)).toEqual([replaced, B.model]);
});

test('runner rejects a direct GLM attempt before calling a provider', async () => {
  let calls = 0;
  // The rejection precedes provider use; avoid credential-dependent GLM resolution.
  const glm = { model: `z-ai/${GLM_MODEL}`, label: 'glm', provider: B.provider };
  await expect(runReviewWithFallback([glm], async () => { calls++; return 'VERDICT: PASS'; }))
    .rejects.toThrow('GLM review is prohibited');
  expect(calls).toBe(0);
});

test('review retries Terra exactly once on overload before Grok, never Claude', async () => {
  const terra = { model: 'gpt-6.1-terra', provider: getProvider('gpt-6.1-terra')!, label: 'terra' };
  const calls: string[] = [];
  const result = await runReviewWithFallback([terra, B, C], async (attempt) => {
    calls.push(attempt.label);
    if (attempt.label === 'terra') throw new Error('server overloaded');
    return 'VERDICT: PASS';
  }, undefined, { terraOverloadOnly: true, maxCalls: 3 }); // 출처: #38365 — Terra 두 번과 Grok 한 번.
  expect(calls).toEqual(['terra', 'terra', 'grok']);
  expect(result.used.label).toBe('grok');
});

test('a non-overload Terra failure is returned without fallback', async () => {
  const terra = { model: 'gpt-6.1-terra', provider: getProvider('gpt-6.1-terra')!, label: 'terra' };
  const calls: string[] = [];
  await expect(runReviewWithFallback([terra, B], async (attempt) => {
    calls.push(attempt.label);
    throw new Error('connection timeout');
  }, undefined, { terraOverloadOnly: true, maxCalls: 3 })).rejects.toThrow('connection timeout'); // 출처: #38365 — Terra 두 번과 Grok 한 번.
  expect(calls).toEqual(['terra']);
});

describe('Claude ACP subscription review', () => {
  const cct = { provider: 'claude-acp' as const };
  const cc = { provider: 'claude-acp' as const, executor: 'cc' as const };
  const env = { PATH: '/bin', ANTHROPIC_API_KEY: 'secret', ANTHROPIC_AUTH_TOKEN: 'token',
    CLAUDE_CODE_OAUTH_TOKEN: 'other', CLAUDE_CODE_USE_VERTEX: '1' };

  test('roleLlm.reviewer is opt-in and policy cap defaults to 60%', () => {
    expect(parseSubscriptionReviewerSpec({ provider: 'claude-acp' })).toEqual(cct);
    expect(parseSubscriptionReviewerSpec({ provider: 'claude-acp', executor: 'cc' })).toEqual(cc);
    expect(parseSubscriptionReviewerSpec({ provider: 'claude-acp', executor: 'unknown' })).toBeUndefined();
    const policy = defaultLlmPolicy();
    expect(policy.roles.reviewer).toBeUndefined();
    expect(policy.caps.claude.harness).toBe(60);
    expect(validateLlmPolicy({ roles: { reviewer: cc }, caps: { claude: { harness: 60 } } }).valid).toBe(true);
    expect(validateLlmPolicy({ roles: { reviewer: { provider: 'claude-acp', executor: 'unknown' } } }).valid).toBe(false);
  });

  test('cct status confirms subscription and measures usage; an unmeasured quota falls back', async () => {
    const calls: string[] = [];
    const runStatus = (command: string, args: string[], cleanEnv: Record<string, string>) => {
      calls.push(`${command} ${args.join(' ')}`);
      expect(cleanEnv.ANTHROPIC_API_KEY).toBeUndefined();
      if (args[0] === 'env') return { status: 0, stdout: proxyEnv };
      return { status: 0, stdout: 'Claude subscription active; usage: 42%' };
    };
    const api = async () => 'VERDICT: PASS';
    const acp = async () => 'VERDICT: WARN';
    expect(await runSubscriptionReviewer(cct, 60, 'review', api, acp, env, { runStatus })).toBe('VERDICT: WARN');
    // Old teamclaude: `--json` is not JSON, so both questions fall back to the text probe.
    expect(calls).toEqual(['teamclaude status --json', 'teamclaude status', 'teamclaude env --no-mitm']);
    expect(await runSubscriptionReviewer(cct, 60, 'review', api, acp, env,
      { runStatus: () => ({ status: 0, stdout: 'Claude subscription active' }) })).toContain('usage unavailable');
  });

  // Key structure of a real `teamclaude status --json` (mbp 10-10); names are fake, quota ratios are 0-1.
  const proxyEnv = 'export ANTHROPIC_BASE_URL=http://localhost:3456\n# TeamClaude env: base-URL mode, localhost:3456\n';
  const tcJson = (accounts: unknown[], currentAccount = 'acct-b') => JSON.stringify({
    accounts, currentAccount, currentAccounts: { anthropic: currentAccount }, switchThreshold: 0.95,
    server: {}, sessions: [], usageDimensions: {},
  });
  const acct = (name: string, quota: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    name, type: 'oauth', provider: 'anthropic', status: 'active', disabled: false, unavailable: null,
    quota: { unified5h: null, unified7d: null, unifiedStatus: null, ...quota }, ...extra,
  });
  const realShape = tcJson([acct('acct-a', {}), acct('acct-b', { unified5h: 0.09, unified7d: 0.5, unifiedStatus: 'allowed' })]);

  test('teamclaude status --json: an active oauth account is a subscription and its quota ratio is a percent', () => {
    expect(parseTeamclaudeStatusJson(realShape)).toEqual({ subscribed: true, usedPercent: 50, reason: 'current-account' });
    const calls: string[] = [];
    const runStatus = (command: string, args: string[]) => {
      calls.push(`${command} ${args.join(' ')}`);
      if (args[0] === 'env') return { status: 0, stdout: proxyEnv };
      return { status: 0, stdout: args.includes('--json') ? realShape : 'Accounts\n  acct-b  active  5h 9%  7d 50%' };
    };
    const ok = subscriptionReviewerAvailability(cct, 60, env, { runStatus }).spawn;
    expect(ok?.command).toBe('claude-agent-acp');
    expect(ok?.env.ANTHROPIC_BASE_URL).toBe('http://localhost:3456');
    expect(calls).toEqual(['teamclaude status --json', 'teamclaude env --no-mitm']);
    // A proxy without a base URL is not a route: fail closed to the default reviewer.
    expect(subscriptionReviewerAvailability(cct, 60, env, { runStatus: (_c: string, args: string[]) =>
      ({ status: 0, stdout: args[0] === 'env' ? '' : realShape }) }).reason).toBe('cct proxy base URL unavailable');
    expect(subscriptionReviewerAvailability(cct, 40, env, { runStatus }).reason).toContain('at harness cap (40%)');
  });

  test('teamclaude status --json: logged-out or api-key-only accounts are not a subscription; unmeasured quota fails closed', () => {
    const apiKeyOnly = tcJson([{ name: 'k', type: 'api-key', status: 'active', disabled: false, quota: { unified5h: 0.1 } }], 'k');
    const loggedOut = tcJson([acct('acct-b', { unified5h: 0.1 }, { status: 'error' }), acct('acct-c', { unified5h: 0.1 }, { disabled: true })]);
    for (const stdout of [apiKeyOnly, loggedOut, tcJson([])]) {
      expect(parseTeamclaudeStatusJson(stdout)?.subscribed).toBe(false);
      expect(subscriptionReviewerAvailability(cct, 60, env, { runStatus: () => ({ status: 0, stdout }) }).reason)
        .toBe('cct subscription check failed');
    }
    const unmeasured = tcJson([acct('acct-b', {})]);
    expect(parseTeamclaudeStatusJson(unmeasured)).toEqual({ subscribed: true, reason: 'quota-unmeasured' });
    expect(subscriptionReviewerAvailability(cct, 60, env, { runStatus: () => ({ status: 0, stdout: unmeasured }) }).reason)
      .toContain('usage unavailable');
    // The routed (current) account's quota gates: another account's low usage does not stand in for it.
    expect(parseTeamclaudeStatusJson(tcJson([acct('acct-a', { unified5h: 0.2 }), acct('acct-b', {})])))
      .toEqual({ subscribed: true, reason: 'quota-unmeasured' });
    // No usable current account: every usable account must be measured, and the highest counts.
    expect(parseTeamclaudeStatusJson(tcJson([acct('acct-a', { unified5h: 0.2 }), acct('acct-c', { unified7d: 0.7 })], 'gone')))
      .toEqual({ subscribed: true, usedPercent: 70, reason: 'max-active-account' });
    expect(parseTeamclaudeStatusJson(tcJson([acct('acct-a', { unified5h: 0.2 }), acct('acct-c', {})], 'gone')))
      .toEqual({ subscribed: true, reason: 'quota-unmeasured' });
    // A bucket nulled by its window reset leaves the other bucket gating; an invalid present value fails closed.
    expect(parseTeamclaudeStatusJson(tcJson([acct('acct-b', { unified5h: null, unified7d: 0.4 })])))
      .toEqual({ subscribed: true, usedPercent: 40, reason: 'current-account' });
    for (const bad of [1.5, -0.1, '0.2', {}]) {
      const stdout = tcJson([acct('acct-b', { unified5h: bad, unified7d: 0.1 })]);
      expect(parseTeamclaudeStatusJson(stdout)).toEqual({ subscribed: true, reason: 'quota-unmeasured' });
      expect(subscriptionReviewerAvailability(cct, 60, env, { runStatus: (_c: string, args: string[]) =>
        ({ status: 0, stdout: args[0] === 'env' ? proxyEnv : stdout }) }).reason).toContain('usage unavailable');
    }
    // A missing bucket key is not a reset: unmeasured, fail closed.
    expect(parseTeamclaudeStatusJson(JSON.stringify({ currentAccount: 'acct-b', accounts: [
      { name: 'acct-b', type: 'oauth', status: 'active', disabled: false, quota: { unified7d: 0.1 } }] })))
      .toEqual({ subscribed: true, reason: 'quota-unmeasured' });
    // A non-boolean `disabled` is another schema, not an enabled account.
    for (const disabled of ['true', null, undefined])
      expect(parseTeamclaudeStatusJson(tcJson([acct('acct-b', { unified5h: 0.1 }, { disabled })]))).toBeUndefined();
  });

  test('teamclaude without --json (non-zero exit or non-JSON) falls back to the text probe', () => {
    const runStatus = (_command: string, args: string[]) => args[0] === 'env' ? { status: 0, stdout: proxyEnv }
      : args.includes('--json') ? { status: 1, stdout: 'unknown option --json' }
      : { status: 0, stdout: 'Claude subscription active; usage: 30%' };
    expect(subscriptionReviewerAvailability(cct, 60, env, { runStatus }).spawn?.command).toBe('claude-agent-acp');
    expect(parseTeamclaudeStatusJson('Claude subscription active')).toBeUndefined();
    expect(parseTeamclaudeStatusJson('{"server":{}}')).toBeUndefined();
    // Another account schema is not this JSON: it must reach the text probe, not read as "no subscription".
    const otherSchema = JSON.stringify({ accounts: [{ kind: 'oauth', state: 'active' }] });
    expect(parseTeamclaudeStatusJson(otherSchema)).toBeUndefined();
    expect(subscriptionReviewerAvailability(cct, 60, env, { runStatus: (_c: string, args: string[]) => args[0] === 'env'
      ? { status: 0, stdout: proxyEnv } : args.includes('--json') ? { status: 0, stdout: otherSchema }
      : { status: 0, stdout: 'Claude subscription active; usage: 30%' } }).spawn?.command).toBe('claude-agent-acp');
  });

  test('a child that never answers the ACP handshake falls back to the default reviewer in bounded time', async () => {
    const { makeAcpReviewLLM } = await import('../agent-substrate/acp-reviewer.js');
    const { getAcpBackend } = await import('../acp/backend-registry.js');
    const t0 = Date.now();
    const text = await runSubscriptionReviewer(cct, 60, 'review', async () => 'VERDICT: PASS',
      (prompt, spawn) => makeAcpReviewLLM({ cwd: process.cwd(), backend: 'claude', env: spawn.env, handshakeTimeoutMs: 300,
        // The pre-fix child: an interactive CLI that never speaks ACP.
        backendSpec: { ...getAcpBackend('claude'), command: '/bin/sleep', args: ['30'] } })(prompt),
      env, { checkSubscription: () => true, usedPercent: () => 10,
        runStatus: () => ({ status: 0, stdout: proxyEnv }) });
    expect(text).toBe('VERDICT: PASS\n[reviewer fallback: ACP review failed; default reviewer used]');
    expect(Date.now() - t0).toBeLessThan(10_000);
  }, 20_000);

  test('fallback notice survives review parsing and appears in rendered review result', async () => {
    const raw = await runSubscriptionReviewer(cct, 60, 'review', async () => 'VERDICT: PASS\nMUST-FIX:\n',
      async () => { throw new Error('ACP must not launch'); }, env,
      { checkSubscription: () => false, usedPercent: () => 10 });
    const result = parseReviewResult(raw);
    expect(result).toMatchObject({ verdict: 'pass', reviewerFallback: 'cct subscription check failed; default reviewer used' });
    expect(renderReview(result)).toContain('[reviewer fallback: cct subscription check failed; default reviewer used]');
  });

  test('both executors run the ACP adapter (not the interactive CLI) without billing credentials; cct routes via the proxy base URL', () => {
    for (const spec of [cct, cc]) {
      expect(subscriptionReviewerSpawn(spec, env)).toMatchObject({ command: 'claude-agent-acp', args: [],
        backendSpec: { id: 'claude', command: 'claude-agent-acp', args: [] } });
    }
    expect(subscriptionReviewerSpawn(cct, env, 'http://localhost:3456').env.ANTHROPIC_BASE_URL).toBe('http://localhost:3456');
    expect(subscriptionReviewerSpawn(cc, env, 'http://localhost:3456').env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(parseTeamclaudeBaseUrl(proxyEnv + '# remote clients must also present the proxy key: ANTHROPIC_API_KEY=x\n'))
      .toBe('http://localhost:3456');
    expect(parseTeamclaudeBaseUrl('export ANTHROPIC_API_KEY=x\n')).toBeUndefined();
    for (const spec of [cct, cc]) {
      const child = subscriptionReviewerSpawn(spec, env).env;
      expect(child.PATH).toBe('/bin');
      for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_VERTEX'])
        expect(child[key]).toBeUndefined();
    }
  });

  test('no setting uses the unchanged default path; subscription failure and cap failure report the fallback', async () => {
    const calls: string[] = [];
    const api = async (_prompt: string) => { calls.push('api'); return 'PASS'; };
    const acp = async (_prompt: string, spawn: ReturnType<typeof subscriptionReviewerSpawn>) => {
      calls.push(spawn.command); return 'ACP PASS';
    };
    expect(await runSubscriptionReviewer(undefined, 60, 'review', api, acp, env)).toBe('PASS');
    expect(calls).toEqual(['api']);
    expect(await runSubscriptionReviewer(cct, 60, 'review', api, acp, env,
      { checkSubscription: () => false, usedPercent: () => 10 })).toBe('PASS\n[reviewer fallback: cct subscription check failed; default reviewer used]');
    expect(await runSubscriptionReviewer(cc, 60, 'review', api, acp, env,
      { checkSubscription: () => true, usedPercent: () => 60 })).toContain('at harness cap (60%)');
    expect(calls).toEqual(['api', 'api', 'api']);
    expect(await runSubscriptionReviewer(cct, 60, 'review', api, acp, env,
      { checkSubscription: () => true, usedPercent: () => 59, runStatus: () => ({ status: 0, stdout: proxyEnv }) })).toBe('ACP PASS');
    expect(calls.at(-1)).toBe('claude-agent-acp');
    expect(await runSubscriptionReviewer(cc, 60, 'review', api, async () => '', env,
      { checkSubscription: () => true, usedPercent: () => 10 })).toContain('ACP review failed; default reviewer used');
  });
});

describe('classifyReviewProviderFailure — 「제공자가 아픈가」만 문다', () => {
  test('⭐ 실물 문면(#10069)을 문다', () => {
    expect(classifyReviewProviderFailure('Codex API error: Our servers are currently overloaded. Please try again later.')).toBe('overloaded');
  });
  test('rate limit · 5xx · timeout 을 각각 가른다', () => {
    expect(classifyReviewProviderFailure('429 rate limit exceeded')).toBe('rate-limited');
    expect(classifyReviewProviderFailure('HTTP 503 Service Unavailable')).toBe('server-error');
    expect(classifyReviewProviderFailure('request timed out')).toBe('timeout');
  });
  test('모델-프로바이더 불일치·기타 오류를 유한 사유로 가른다', () => {
    expect(classifyReviewProviderFailure("Codex API 400: The 'grok-4.6' model is not supported when using Codex")).toBe('model-provider-mismatch');
    expect(classifyReviewProviderFailure('prompt too long: 200000 tokens')).toBe('other');
    expect(classifyReviewProviderFailure('invalid api key')).toBe('other');
  });
  test('OpenRouter 자격 미설정은 다른 프로바이더로 넘길 수 있는 가용성 실패다', () => {
    expect(classifyReviewProviderFailure('openrouter unavailable: configure apiKey via `elanous setup`')).toBe('credentials-unavailable');
  });
  test('Grok의 XAI_API_KEY 안내도 자격 미설정으로 분류한다', () => {
    expect(classifyReviewProviderFailure('Grok unavailable: run `grok login` (구독) 또는 XAI_API_KEY/GROK_API_KEY 설정')).toBe('credentials-unavailable');
  });
});

describe('self review isolated CLI model routing', () => {
  test('--model glm is rejected without a provider call', () => {
    const root = mkdtempSync(join(tmpdir(), 'elanous-review-glm-'));
    const configDir = join(root, '.elanous-test');
    const binDir = join(root, 'bin');
    const capture = join(root, 'request.json');
    try {
      mkdirSync(configDir);
      mkdirSync(binDir);
      writeFileSync(join(configDir, 'config.json'), JSON.stringify({ llm: { provider: 'openai-codex', model: 'gpt-6-sol', apiKey: 'test-openrouter-key' } }));
      writeFileSync(join(binDir, 'gh'), `#!/bin/sh\nif [ "$1" = "api" ]; then printf 'diff --git a/x b/x\\n@@\\n+ok\\n'; exit 0; fi\necho '{"title":"review","body":"","headRefOid":"0123456789abcdef0123456789abcdef01234567","baseRefOid":"aaaabbbbccccddddeeeeffff0000111122223333"}'\n`, { mode: 0o755 });
      const preload = join(root, 'capture.ts');
      writeFileSync(preload, `const requests = []; globalThis.fetch = async (input, init) => { requests.push({ url: String(input), body: JSON.parse(String(init?.body)) }); await Bun.write(${JSON.stringify(capture)}, JSON.stringify(requests)); if (!String(input).startsWith('https://openrouter.ai/')) throw new Error('Codex OAuth misroute: ' + input); return new Response('data: {"choices":[{"delta":{"content":"VERDICT: PASS"}}]}\\n\\ndata: [DONE]\\n\\n', { status: 200, headers: { 'content-type': 'text/event-stream' } }); };`);
      const childEnv: Record<string, string | undefined> = { ...process.env, PATH: `${binDir}:${process.env.PATH}`, OPENROUTER_API_KEY: 'test-openrouter-key', OPENAI_API_KEY: 'test-codex-key', CODEX_AUTH_TOKEN: 'test-oauth-token' };
      delete childEnv.ELANOUS_TEST_FAKE_LLM;
      const run = spawnSync(process.execPath, ['--preload', preload, join(import.meta.dir, '..', '..', 'bin/elanous.mjs'), `--test=${configDir}`, '--config-dir', configDir, 'self', 'review', '1', '--json', '--model', 'glm'],
        { cwd: root, env: childEnv, encoding: 'utf8', timeout: 90_000 });
      expect(run.status, `stdout=${run.stdout}\nstderr=${run.stderr}`).not.toBe(0);
      expect(existsSync(capture)).toBe(false);
      expect(`${run.stdout}\n${run.stderr}`).toContain('GLM');
      const rejected = spawnSync(process.execPath, [join(import.meta.dir, '..', '..', 'bin/elanous.mjs'), `--test=${configDir}`, '--config-dir', configDir, 'self', 'review', '1', '--json', '--model', GLM_MODEL],
        { cwd: root, env: childEnv, encoding: 'utf8', timeout: 90_000 });
      expect(rejected.status).not.toBe(0);
      expect(`${rejected.stdout}\n${rejected.stderr}`).toContain('GLM');
      expect(existsSync(capture)).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120_000);
});

describe('self implement reviewDiff fallback route', () => {
  test('primary overload does not call a configured GLM fallback', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'elanous-review-fallback-seam-'));
    const originalOpenRouterKey = process.env.OPENROUTER_API_KEY;
    const calls: string[] = [];
    try {
      clearLaunchRoleLlmOverrides();
      process.env.OPENROUTER_API_KEY = 'test-review-openrouter-key';
      writeFileSync(join(repo, 'changed.ts'), 'export const changed = true;\n');
      setUserConfigOverlay((config) => ({ ...config,
        roleLlm: {}, roleModelTiers: {}, roleModels: { review: 'openrouter/qwen/qwen3.5-plus-02-15' },
        llm: { ...config.llm, provider: 'openrouter', reviewFallbackModels: ['glm'] },
      }));
      const fakeStream = (async (_messages: unknown, _chunk: unknown, opts: { model?: string }) => {
        calls.push(opts.model ?? 'none');
        throw new Error('Our servers are currently overloaded.');
      }) as unknown as typeof streamLLM;
      const seams = await buildDefaultSelfImplementSeams(planDevPipeline({ input: { text: 'review fallback' } }), {
        toolReviewerRate: 0,
        streamLLM: fakeStream,
        reviewScopeDiff: async () => 'diff --git a/changed.ts b/changed.ts\n+export const changed = true;\n',
      });
      const review = await seams.reviewDiff!(repo, { goal: 'review fallback' });
      expect(review.reviewed).toBe(false);
      expect(review.failureReason).toContain('overloaded');
      expect(calls).toEqual(['openrouter/qwen/qwen3.5-plus-02-15']);
    } finally {
      if (originalOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = originalOpenRouterKey;
      setUserConfigOverlay(null);
      clearLaunchRoleLlmOverrides();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('REVIEW-GLM-INHERITED-SKIP — the real seam with a GLM review role', () => {
  test('a GLM review role builds the seam and the review call goes to a non-GLM model', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'elanous-review-glm-seam-'));
    const originalOpenRouterKey = process.env.OPENROUTER_API_KEY;
    const calls: string[] = [];
    try {
      clearLaunchRoleLlmOverrides();
      process.env.OPENROUTER_API_KEY = 'test-review-openrouter-key';
      writeFileSync(join(repo, 'changed.ts'), 'export const changed = true;\n');
      setUserConfigOverlay((config) => ({ ...config,
        roleLlm: {}, roleModelTiers: {}, roleModels: { review: GLM_OPENROUTER_MODEL },
        llm: { ...config.llm, provider: 'openrouter', reviewFallbackModels: ['glm', 'grok-4'] },
      }));
      const providers: string[] = [];
      const fakeStream = (async (_messages: unknown, _chunk: unknown, opts: { model?: string; provider?: { name?: string } }) => {
        calls.push(opts.model ?? 'none');
        providers.push(opts.provider?.name ?? 'none');
        throw new Error('Our servers are currently overloaded.');
      }) as unknown as typeof streamLLM;
      // Before the fix this threw «GLM review is prohibited» here, before any run started.
      const seams = await buildDefaultSelfImplementSeams(planDevPipeline({ input: { text: 'glm review role' } }), {
        toolReviewerRate: 0,
        streamLLM: fakeStream,
        reviewScopeDiff: async () => 'diff --git a/changed.ts b/changed.ts\n+export const changed = true;\n',
      });
      await seams.reviewDiff!(repo, { goal: 'glm review role' });
      expect(calls.length).toBeGreaterThan(0);
      expect(calls[0]).toMatch(/^grok/);
      expect(calls.some((model) => isGlmReviewModel(model))).toBe(false);
      // The GLM role's pinned openrouter provider must not ride along with the replacement reviewer.
      expect(providers[0]).toBe('grok');
      expect(providers).not.toContain('openrouter');
    } finally {
      if (originalOpenRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = originalOpenRouterKey;
      setUserConfigOverlay(null);
      clearLaunchRoleLlmOverrides();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('buildReviewProviderAttempts — 순서와 중복 제거', () => {
  test('Pod 리뷰 정책은 기본·설정 폴백 중 Codex 이외 provider를 모두 제외한다', () => {
    const glm = { model: 'openrouter/qwen/qwen3.5-plus-02-15', label: 'primary' };
    const config = getUserConfig();
    const codexModel = 'gpt-6.1-sol';
    const codex = {
      model: codexModel,
      provider: getProviderForConfig({ ...config, llm: { ...config.llm, provider: 'openai-codex' } }, codexModel),
      label: 'codex-credits',
    };
    const plan = planReviewProviderAttempts(glm, [B, { ...glm, label: 'configured-glm' }, codex], {
      skipUnavailableProviders: true,
      allowedProviderNames: ['openai-codex'],
      isAvailable: () => true,
    });

    expect(plan.attempts.map((attempt) => [attempt.label, attempt.provider?.name])).toEqual([['codex-credits', 'openai-codex']]);
    expect(plan.skipped.map((candidate) => [candidate.label, candidate.provider, candidate.why])).toEqual([
      ['primary', 'openrouter', 'provider-not-allowed'],
      ['grok', 'grok', 'provider-not-allowed'],
    ]);
  });

  test('Pod 리뷰에서 허용되지 않은 후보만 있으면 사유를 남기고 호출 후보를 비운다', () => {
    const plan = planReviewProviderAttempts({ model: 'openrouter/qwen/qwen3.5-plus-02-15', label: 'primary' }, [B], {
      skipUnavailableProviders: true,
      allowedProviderNames: ['openai-codex'],
      isAvailable: () => true,
    });

    expect(plan.attempts).toEqual([]);
    expect(plan.skipped.map(({ label, provider, why }) => [label, provider, why])).toEqual([
      ['primary', 'openrouter', 'provider-not-allowed'],
      ['grok', 'grok', 'provider-not-allowed'],
    ]);
    expect(noUsableReviewProviderError(plan.skipped).message).toContain('provider-not-allowed');
  });

  test('Pod에서는 자격 없는 primary를 건너뛰고 다음 사용 가능한 provider를 고른다', () => {
    const plan = planReviewProviderAttempts(B, [A], {
      skipUnavailableProviders: true,
      isAvailable: (provider) => provider.name !== 'grok',
    });
    expect(plan.attempts.map((attempt) => attempt.label)).toEqual(['codex']);
    expect(plan.skipped).toEqual([{ label: 'grok', model: B.model, provider: 'grok', why: 'no-credential' }]);
  });

  test('unresolved primary log includes a stable why code', () => {
    const events: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
    const spy = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data?: unknown) => {
      events.push({ category, event, data: (data ?? {}) as Record<string, unknown> });
    }) as typeof debug.log);
    try {
      planReviewProviderAttempts(B, [A], { skipUnavailableProviders: true, isAvailable: () => false });
      expect(events).toContainEqual(expect.objectContaining({ category: 'review.fallback', event: 'primary-unresolved',
        data: expect.objectContaining({ why: 'no-credential' }) }));
    } finally { spy.mockRestore(); }
  });

  test('Pod의 모든 provider가 자격 없으면 후보별 사유를 포함한 명확한 오류를 만든다', () => {
    const plan = planReviewProviderAttempts(A, [B], {
      skipUnavailableProviders: true,
      isAvailable: () => false,
    });
    expect(plan.attempts).toEqual([]);
    expect(noUsableReviewProviderError(plan.skipped).message)
      .toBe(`no-usable-provider: ${A.provider.name}(${A.model})=no-credential, grok(${B.model})=no-credential`);
  });

  test('기본 provider fallback은 provider inference 가능한 canonical 모델 ID를 쓴다', () => {
    expect(defaultReviewFallbackModel('grok')).toBe('claude-opus-5-5');
    expect(defaultReviewFallbackModel('openrouter')).toBe('grok-4.7');
  });

  test('self review rejects glm before routing while preserving other model routing', () => {
    expect(() => buildReviewProviderAttempts({ model: 'glm', label: 'primary' }, [A]))
      .toThrow('GLM review is prohibited');
    for (const fallbacks of [[], [B]]) {
      for (const model of ['claude', 'unregistered-review-model']) {
        const attempts = buildReviewProviderAttempts({ model, label: 'primary' }, fallbacks);
        expect(attempts[0]).toMatchObject({ model, label: 'primary' });
        expect(attempts[0]?.provider).toBeUndefined();
        if (fallbacks.length) expect(attempts[1]).toBe(B);
      }
    }
    const mismatched = buildReviewProviderAttempts({ model: 'grok-4', provider: A.provider, label: 'primary' }, [B]);
    expect(mismatched[0]?.provider).toBeUndefined();
    expect(mismatched[1]).toBe(B);
  });

  test('명시한 primary provider 객체의 사용자 설정을 보존한다', () => {
    const custom = { ...getProvider('grok-4'), available: () => true };
    const attempts = buildReviewProviderAttempts({ model: 'grok-4', provider: custom, label: 'custom' }, [A]);
    expect(attempts[0]?.model).toBe('grok-4');
    expect(attempts[0]?.provider).toBe(custom);
  });

  test('primary overload does not call the prohibited GLM fallback', async () => {
    const attempts = buildReviewProviderAttempts(A, [{ model: 'glm', label: 'glm' }]);
    const calls: string[] = [];
    await expect(runReviewWithFallback(attempts, async (attempt) => {
      calls.push(attempt.model);
      throw new Error('Our servers are currently overloaded.');
    })).rejects.toThrow('Our servers are currently overloaded.');
    expect(calls).toEqual([A.model]);
  });

  test('fallback의 모호한 모델과 잘못 지정된 provider는 명시 거부한다', () => {
    expect(() => buildReviewProviderAttempts(A, [{ model: 'unregistered-review-model', label: 'unknown' }]))
      .toThrow(/ambiguous or unsupported fallback model/);
    expect(() => buildReviewProviderAttempts(A, [{ model: 'grok-4', provider: A.provider, label: 'wrong' }]))
      .toThrow(/unsupported provider/);
  });

  test('GLM primary is rejected even when aliases or other fallback candidates exist', () => {
    expect(() => buildReviewProviderAttempts({ model: 'glm', label: 'primary' }, [
      { model: 'glm', label: 'duplicate-alias' },
      { model: GLM_OPENROUTER_MODEL, label: 'duplicate-canonical' },
      B,
    ])).toThrow('GLM review is prohibited');
  });

  test('기본이 «맨 앞»이고 중복 모델은 빠진다', () => {
    expect(buildReviewProviderAttempts(A, [B, A, C]).map((x) => x.label)).toEqual(['codex', 'grok', 'claude']);
  });
  test('⛔ 빈 모델은 무시한다', () => {
    expect(buildReviewProviderAttempts(A, [{ model: '  ', label: 'x' }]).map((x) => x.label)).toEqual(['codex']);
  });
});

describe('runReviewWithFallback — 계약 넷', () => {
  test('① 첫 시도 성공이면 종전과 «동일»하다', async () => {
    const calls: string[] = [];
    const r = await runReviewWithFallback([A, B], async (a) => { calls.push(a.label); return 'PASS'; });
    expect(r.text).toBe('PASS');
    expect(r.used.label).toBe('codex');
    expect(calls).toEqual(['codex']);
  });

  test('해석된 프로바이더는 별도 resolved 관측에 기록하고 attempt는 한 번만 남긴다', async () => {
    const seen: Array<{ event: string; data: ReviewFallbackObservation }> = [];
    const observe = (event: string, data: ReviewFallbackObservation) => { seen.push({ event, data }); };
    await runReviewWithFallback([A], async (_attempt, resolved) => {
      resolved('openai-codex');
      return 'PASS';
    }, observe);
    await runReviewWithFallback([A], async (_attempt, resolved) => {
      resolved(A.provider.name);
      return 'PASS';
    }, observe);
    await runReviewWithFallback([A], async () => 'PASS', observe);

    const attempts = seen.filter(({ event }) => event === 'attempt');
    const resolved = seen.filter(({ event }) => event === 'resolved');
    expect(attempts).toEqual([
      { event: 'attempt', data: { attempt: 1, total: 1, label: 'codex', model: A.model, provider: A.provider.name } },
      { event: 'attempt', data: { attempt: 1, total: 1, label: 'codex', model: A.model, provider: A.provider.name } },
      { event: 'attempt', data: { attempt: 1, total: 1, label: 'codex', model: A.model, provider: A.provider.name } },
    ]);
    expect(resolved).toEqual([
      { event: 'resolved', data: { attempt: 1, total: 1, label: 'codex', model: A.model, provider: A.provider.name, resolvedProvider: 'openai-codex' } },
      { event: 'resolved', data: { attempt: 1, total: 1, label: 'codex', model: A.model, provider: A.provider.name, resolvedProvider: A.provider.name } },
    ]);
  });

  test('provider 시도와 비어 있지 않은 논리 리뷰 완료를 분리한다', async () => {
    const count = async (run: (observe: (event: string, data: ReviewFallbackObservation) => void) => Promise<unknown>) => {
      const seen: string[] = [];
      await run((event) => { seen.push(event); });
      return {
        attempts: seen.filter((event) => event === 'attempt').length,
        completed: seen.filter((event) => event === 'completed').length,
      };
    };

    await expect(count((observe) => runReviewWithFallback([A, B], async () => 'PASS', observe)))
      .resolves.toEqual({ attempts: 1, completed: 1 });
    await expect(count((observe) => runReviewWithFallback([A, B], async (attempt) => {
      if (attempt === A) throw new Error('Our servers are currently overloaded.');
      return 'PASS';
    }, observe))).resolves.toEqual({ attempts: 2, completed: 1 });
    await expect(count((observe) => runReviewWithFallback([A, B], async (attempt) => {
      if (attempt === A) throw new Error('Our servers are currently overloaded.');
      return '   ';
    }, observe))).resolves.toEqual({ attempts: 2, completed: 0 });
  });

  test('확정 뒤 실패도 실제 프로바이더를 남기며 다음 시도로 새지 않는다', async () => {
    const seen: Array<{ event: string; data: ReviewFallbackObservation }> = [];
    await expect(runReviewWithFallback([A, B], async (attempt, resolved) => {
      if (attempt === A) {
        resolved('openai-codex');
        throw new Error('Our servers are currently overloaded.');
      }
      return 'PASS';
    }, (event, data) => { seen.push({ event, data }); })).resolves.toMatchObject({ used: B });

    expect(seen).toContainEqual({
      event: 'fallback',
      data: { attempt: 1, total: 2, label: 'codex', model: A.model, provider: A.provider.name, resolvedProvider: 'openai-codex', afterReason: 'overloaded', errorMessage: 'Our servers are currently overloaded.' },
    });
    expect(seen).toContainEqual({
      event: 'attempt',
      data: { attempt: 2, total: 2, label: 'grok', model: B.model, provider: B.provider.name, afterReason: 'overloaded' },
    });
  });

  test('⭐ 과부하면 다음 제공자로 넘어가고 «전이가 관측»된다', async () => {
    const seen: Array<{ e: string; label: string; after?: string }> = [];
    const r = await runReviewWithFallback([A, B], async (a) => {
      if (a.label === 'codex') throw new Error('Our servers are currently overloaded.');
      return 'PASS from grok';
    }, (e, d) => { seen.push({ e, label: d.label, after: d.afterReason }); });
    expect(r.used.label).toBe('grok');
    expect(r.attemptIndex).toBe(1);
    expect(seen.map((s) => s.e)).toEqual(['attempt', 'fallback', 'attempt', 'completed']);
    // ⛔ 「왜 넘어갔나」가 값으로 남는다 — 나중에 세려면 이게 있어야 한다
    expect(seen[1]!.after).toBe('overloaded');
    expect(seen[2]!.after).toBe('overloaded');
  });

  test('OpenRouter 자격이 없으면 설정된 다음 제공자를 시도한다', async () => {
    const openrouter = { model: 'openrouter/qwen/qwen3.5-plus-02-15', provider: getProvider('openrouter/qwen/qwen3.5-plus-02-15')!, label: 'openrouter' };
    const calls: string[] = [];
    const seen: Array<{ event: string; data: ReviewFallbackObservation }> = [];
    const result = await runReviewWithFallback([openrouter, B], async (attempt) => {
      calls.push(attempt.label);
      if (attempt === openrouter) throw new Error('openrouter unavailable: configure apiKey via `elanous setup`');
      return 'PASS from grok';
    }, (event, data) => seen.push({ event, data }));

    expect(calls).toEqual(['openrouter', 'grok']);
    expect(result).toMatchObject({ text: 'PASS from grok', used: B, attemptIndex: 1 });
    expect(seen.map(({ event }) => event)).toEqual(['attempt', 'fallback', 'attempt', 'completed']);
    expect(seen[1]?.data).toMatchObject({ afterReason: 'credentials-unavailable' });
  });

  test('Grok 구독/API 자격이 호출 전 사라져도 설정된 다음 provider로 넘어간다', async () => {
    const calls: string[] = [];
    const result = await runReviewWithFallback([B, A], async (attempt) => {
      calls.push(attempt.label);
      if (attempt === B) throw new Error('Grok unavailable: run `grok login` (구독) 또는 XAI_API_KEY/GROK_API_KEY 설정');
      return 'PASS from codex';
    });
    expect(calls).toEqual(['grok', 'codex']);
    expect(result).toMatchObject({ text: 'PASS from codex', used: A, attemptIndex: 1 });
  });

  test('Pod 재확인에서 호출 직전 사라진 provider를 건너뛰고 전부 사라지면 후보별 사유를 낸다', async () => {
    const calls: string[] = [];
    const checked: string[] = [];
    const availableAtCall = (attempt: typeof A | typeof B) => {
      checked.push(attempt.label);
      return attempt === B;
    };
    const result = await runReviewWithFallback([A, B], async (attempt) => {
      calls.push(attempt.label);
      return 'PASS from grok';
    }, () => {}, { skipUnavailable: (attempt) => availableAtCall(attempt as typeof A | typeof B)
      ? undefined
      : { label: attempt.label, model: attempt.model, provider: attempt.provider!.name, why: 'no-credential' } });
    expect(checked).toEqual(['codex', 'grok']);
    expect(calls).toEqual(['grok']);
    expect(result.used).toBe(B);

    await expect(runReviewWithFallback([A, B], async (attempt) => {
      calls.push(attempt.label);
      return 'should not call';
    }, () => {}, {
      preSkipped: [{ label: 'primary', model: GLM_OPENROUTER_MODEL, provider: 'openrouter', why: 'no-credential' }],
      skipUnavailable: (attempt) => ({ label: attempt.label, model: attempt.model,
        provider: attempt.provider!.name, why: 'availability-check-failed' }),
    }))
      .rejects.toThrow(`no-usable-provider: openrouter(${GLM_OPENROUTER_MODEL})=no-credential, ${A.provider.name}(${A.model})=availability-check-failed, grok(${B.model})=availability-check-failed`);
    expect(calls).toEqual(['grok']);
  });

  test('Pod skips do not consume the two-call budget before a later available provider', async () => {
    const calls: string[] = [];
    const result = await runReviewWithFallback([A, B, C], async (attempt) => {
      calls.push(attempt.label);
      return 'PASS from claude';
    }, () => {}, {
      maxCalls: 2,
      skipUnavailable: (attempt) => attempt === C ? undefined : {
        label: attempt.label, model: attempt.model, provider: attempt.provider!.name, why: 'no-credential',
      },
    });
    expect(calls).toEqual(['claude']);
    expect(result.used).toBe(C);
  });

  test('a later unavailable candidate does not replace the previous provider error', async () => {
    {
      const calls: string[] = [];
      await expect(runReviewWithFallback([A, B], async (attempt) => {
        calls.push(attempt.label);
        throw new Error('Our servers are currently overloaded.');
      }, () => {}, {
        skipUnavailable: (attempt) => attempt === B
          ? { label: attempt.label, model: attempt.model, provider: attempt.provider!.name, why: 'no-credential' }
          : undefined,
      })).rejects.toThrow('Our servers are currently overloaded.');
      expect(calls).toEqual(['codex']);
    }

    {
      const calls: string[] = [];
      await expect(runReviewWithFallback([A, B, C], async (attempt) => {
        calls.push(attempt.label);
        throw new Error(attempt === A ? 'Our servers are currently overloaded.' : 'rate limit exceeded');
      }, () => {}, {
        maxCalls: 2,
        skipUnavailable: (attempt) => attempt === C
          ? { label: attempt.label, model: attempt.model, provider: attempt.provider!.name, why: 'no-credential' }
          : undefined,
      })).rejects.toThrow('rate limit exceeded');
      expect(calls).toEqual(['codex', 'grok']);
    }
  });

  test('② 폴백 불가능한 오류는 사유를 남기고 즉시 던진다 — 다른 모델로 안 샌다', async () => {
    const calls: string[] = [];
    await expect(runReviewWithFallback([A, B], async (a) => {
      calls.push(a.label); throw new Error('prompt too long');
    })).rejects.toThrow('prompt too long');
    expect(calls).toEqual(['codex']);
  });

  test('모델-프로바이더 불일치·과부하·기타 실패는 유한 사유와 원문으로 관측된다', async () => {
    const observed: Array<{ reason?: string; message?: string }> = [];
    for (const [message, reason] of [
      ["Codex API 400: The 'grok-4.6' model is not supported when using Codex", 'model-provider-mismatch'],
      ['Our servers are currently overloaded.', 'overloaded'],
      ['invalid api key', 'other'],
    ] as const) {
      await expect(runReviewWithFallback([A], async () => { throw new Error(message); }, (_event, data) => {
        if (data.afterReason) observed.push({ reason: data.afterReason, message: data.errorMessage });
      })).rejects.toThrow(message);
    }
    expect(observed).toEqual([
      { reason: 'model-provider-mismatch', message: "Codex API 400: The 'grok-4.6' model is not supported when using Codex" },
      { reason: 'overloaded', message: 'Our servers are currently overloaded.' },
      { reason: 'other', message: 'invalid api key' },
    ]);
  });

  test('프로바이더를 못 정한 모델은 호출하지 않고 사유를 남긴 뒤 다음 시도로 간다', async () => {
    const seen: Array<{ event: string; reason?: string; message?: string }> = [];
    const r = await runReviewWithFallback([
      { model: 'unregistered-review-model', label: 'unknown' },
      B,
    ], async (attempt) => {
      expect(attempt.label).toBe('grok');
      return 'PASS';
    }, (event, data) => { seen.push({ event, reason: data.afterReason, message: data.errorMessage }); });
    expect(r.used).toBe(B);
    expect(seen).toEqual([
      { event: 'attempt', reason: undefined, message: undefined },
      { event: 'fallback', reason: 'unknown-model-provider', message: 'review fallback: unable to infer provider for model unregistered-review-model' },
      { event: 'attempt', reason: 'unknown-model-provider', message: undefined },
      { event: 'completed', reason: 'unknown-model-provider', message: undefined },
    ]);
  });

  test('③ 전부 실패하면 «마지막» 오류를 던진다 — 첫 오류로 덮지 않는다', async () => {
    await expect(runReviewWithFallback([A, B], async (a) => {
      throw new Error(a.label === 'codex' ? 'overloaded' : 'HTTP 503 last one');
    })).rejects.toThrow('HTTP 503 last one');
  });

  test('④ 시도가 없으면 이름을 대고 거부한다', async () => {
    await expect(runReviewWithFallback([], async () => 'x')).rejects.toThrow('no attempts configured');
  });

  test('⛔ 관측 콜백이 던져도 리뷰를 막지 않는다', async () => {
    const r = await runReviewWithFallback([A], async () => 'PASS', () => { throw new Error('sink down'); });
    expect(r.text).toBe('PASS');
  });
});

// 🩸 B8(2026-09-25): 기대값에 `grok-4.6` 을 박아 두어 사다리가 4.7 로 옮겨지자 main 에서 둘이 빨갛게 됐다 — 사다리에서 파생한다.
const GROK_LADDER = resolveModelAlias('grok')!;

describe('reviewFallbackModelsFromConfig — config 노브', () => {
  test('⭐ 기본은 «빈 목록» — 이 착지는 기전만 세우고 동작을 «안» 바꾼다', async () => {
    const { reviewFallbackModelsFromConfig } = await import('./review-provider-fallback.js');
    expect(reviewFallbackModelsFromConfig(() => ({}))).toEqual([]);
    expect(reviewFallbackModelsFromConfig(() => ({ llm: {} }))).toEqual([]);
  });

  test('문자열 배열만 받고 공백·비문자열은 버리며 별칭을 정식 모델명으로 해석한다', async () => {
    const { reviewFallbackModelsFromConfig } = await import('./review-provider-fallback.js');
    expect(reviewFallbackModelsFromConfig(() => ({
      llm: { reviewFallbackModels: ['grok', 'grok-fast', '  ', 7, ' claude-opus ', 'unknown-model'] as unknown },
    }))).toEqual([GROK_LADDER, resolveModelAlias('grok-fast')!, 'claude-opus', 'unknown-model']);
  });

  test('해석된 폴백도 주 모델 뒤의 시도 목록에만 추가한다', async () => {
    const { reviewFallbackModelsFromConfig } = await import('./review-provider-fallback.js');
    const models = reviewFallbackModelsFromConfig(() => ({ llm: { reviewFallbackModels: ['grok'] } }));
    expect(buildReviewProviderAttempts(A, models.map((model) => ({ model, label: model })))).toEqual([
      A,
      { model: GROK_LADDER, provider: getProvider(GROK_LADDER), label: GROK_LADDER },
    ]);
  });

  test('⛔ 읽기가 던져도 «막지» 않는다 — 폴백 없이 종전대로 돈다', async () => {
    const { reviewFallbackModelsFromConfig } = await import('./review-provider-fallback.js');
    expect(reviewFallbackModelsFromConfig(() => { throw new Error('config down'); })).toEqual([]);
  });
});

// TA-POD-REVIEW-PROVIDER-ALLOW — decision table: role × available candidates × grok usage × GLM attempted for review.
// Expected values are independent literals (rule 11); grok usage goes through the production 70% reader.
describe('TA-POD-REVIEW-PROVIDER-ALLOW — per-role provider chains', () => {
  const TERRA = 'gpt-6.1-terra';
  const GROK = 'grok-4.7';
  const QWEN = 'openrouter/openai/gpt-6-luna';
  const GLM = GLM_OPENROUTER_MODEL;
  const grokAt = (usedPercent: number | null) => () => grokQuotaFromUsageSnapshot(usedPercent === null ? null : { windows: [{ kind: 'weekly', remainingPercent: 100 - usedPercent }] });
  const only = (...providers: string[]) => (candidate: ChainCandidate) => providers.includes(candidate.provider);
  const ALL = only('openai-codex', 'grok', 'openrouter');

  function captureChainEvents() {
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const off = debug.registerSink({ name: `role-chain-${Math.random()}`, emit: ({ category, event, data }) => {
      if (category === 'self-dev.role-chain') events.push({ event, data: data as Record<string, unknown> });
    } });
    return { events, off };
  }

  const table: Array<[string, Parameters<typeof resolveRoleProviderChain>[0], Parameters<typeof resolveRoleProviderChain>[1], string[], Array<[string, string]>]> = [
    ['review · all available · grok 79% → Terra, grok, luna', 'review', { isAvailable: ALL, grokQuota: grokAt(79) }, [TERRA, GROK, QWEN], []],
    ['review · grok at 80% (CEO 12-01 23:2x cut) → grok skipped', 'review', { isAvailable: ALL, grokQuota: grokAt(80) }, [TERRA, QWEN], [[GROK, 'grok-usage-at-or-above-70']]],
    ['review · grok unmeasured → fails closed, grok skipped', 'review', { isAvailable: ALL, grokQuota: grokAt(null) }, [TERRA, QWEN], [[GROK, 'grok-usage-unmeasured']]],
    ['review · no codex credential → grok then luna', 'review', { isAvailable: only('grok', 'openrouter'), grokQuota: grokAt(10) }, [GROK, QWEN], [[TERRA, 'no-credential']]],
    ['judgement · codex only → Terra', 'judgement', { isAvailable: only('openai-codex'), grokQuota: grokAt(10) }, [TERRA], [[GROK, 'no-credential'], [QWEN, 'no-credential']]],
    ['recovery · openrouter child → glm first, codex stays', 'recovery', { isAvailable: ALL }, [GLM, TERRA], []],
    ['recovery · no codex → glm only', 'recovery', { isAvailable: only('openrouter') }, [GLM], [[TERRA, 'no-credential']]],
    ['recovery · other child (no openrouter) → codex', 'recovery', { isAvailable: only('openai-codex') }, [TERRA], [[GLM, 'no-credential']]],
    ['review · availability check throws → availability-check-failed', 'review', { isAvailable: () => { throw new Error('probe down'); }, grokQuota: grokAt(10) }, [],
      [[TERRA, 'availability-check-failed'], [GROK, 'availability-check-failed'], [QWEN, 'availability-check-failed']]],
  ];
  for (const [name, role, deps, candidates, skipped] of table) {
    test(name, () => {
      const r = resolveRoleProviderChain(role, { config: { llm: {} }, ...deps });
      expect(r.source).toBe('default');
      expect(r.candidates.map((c) => c.model)).toEqual(candidates);
      expect(r.skipped.map((s) => [s.model, s.why])).toEqual(skipped);
    });
  }

  test('review · nothing usable → exhausted reason names the role and every candidate, with an event', () => {
    const { events, off } = captureChainEvents();
    try {
      const r = resolveRoleProviderChain('review', { config: { llm: {} }, isAvailable: only(), grokQuota: grokAt(80) });
      expect(r.candidates).toEqual([]);
      expect(r.exhaustedReason).toBe('role-chain-exhausted: review: openai-codex(gpt-6.1-terra)=no-credential, grok(grok-4.7)=grok-usage-at-or-above-70, openrouter(openrouter/openai/gpt-6-luna)=no-credential');
      expect(events.map((e) => [e.event, e.data.role])).toEqual([['exhausted', 'review']]);
    } finally { off(); }
  });

  test('GLM configured for review or judgement is refused with an event; recovery may use it', () => {
    const { events, off } = captureChainEvents();
    try {
      const config = { llm: { roleProviderChains: { review: [GLM_MODEL, QWEN], judgement: [GLM], recovery: [GLM] } } };
      const review = resolveRoleProviderChain('review', { config, isAvailable: ALL });
      expect(review.source).toBe('config');
      expect(review.candidates.map((c) => c.model)).toEqual([QWEN]);
      expect(review.skipped.map((s) => [s.model, s.why])).toEqual([[GLM_MODEL, 'not-in-review-allowlist']]);
      const judgement = resolveRoleProviderChain('judgement', { config, isAvailable: ALL });
      expect(judgement.exhaustedReason).toBe(`role-chain-exhausted: judgement: openrouter(${GLM_OPENROUTER_MODEL})=not-in-review-allowlist`);
      expect(resolveRoleProviderChain('recovery', { config, isAvailable: ALL }).candidates.map((c) => c.model)).toEqual([GLM]);
      expect(events.map((e) => [e.event, e.data.role, e.data.model ?? null])).toEqual([
        ['review-not-allowed', 'review', GLM_MODEL],
        ['review-not-allowed', 'judgement', GLM_OPENROUTER_MODEL],
        ['exhausted', 'judgement', null],
      ]);
    } finally { off(); }
  });

  test('review · judgement allowlist refuses every non-allowed spelling — prefix, path, and suffix bypass forms (JUD-B #90187 ③)', () => {
    const { events, off } = captureChainEvents();
    try {
      const config = { llm: { roleProviderChains: {
        review: [`z-ai-${GLM_MODEL}`, `${GLM_OPENROUTER_MODEL}:free`, 'anthropic/claude-opus-5.5', TERRA],
        judgement: [GLM],
        recovery: [GLM],
      } } };
      const review = resolveRoleProviderChain('review', { config, isAvailable: ALL });
      expect(review.candidates.map((c) => c.model)).toEqual([TERRA]);
      expect(review.skipped.map((s) => [s.model, s.why])).toEqual([
        [`z-ai-${GLM_MODEL}`, 'not-in-review-allowlist'],
        [`${GLM_OPENROUTER_MODEL}:free`, 'not-in-review-allowlist'],
        ['anthropic/claude-opus-5.5', 'not-in-review-allowlist'],
      ]);
      const judgement = resolveRoleProviderChain('judgement', { config, isAvailable: ALL });
      expect(judgement.exhaustedReason).toBe(`role-chain-exhausted: judgement: openrouter(${GLM_OPENROUTER_MODEL})=not-in-review-allowlist`);
      expect(resolveRoleProviderChain('recovery', { config, isAvailable: ALL }).candidates.map((c) => c.model)).toEqual([GLM]);
      expect(events.map((e) => [e.event, e.data.role, e.data.model ?? null])).toEqual([
        ['review-not-allowed', 'review', `z-ai-${GLM_MODEL}`],
        ['review-not-allowed', 'review', `${GLM_OPENROUTER_MODEL}:free`],
        ['review-not-allowed', 'review', 'anthropic/claude-opus-5.5'],
        ['review-not-allowed', 'judgement', GLM_OPENROUTER_MODEL],
        ['exhausted', 'judgement', null],
      ]);
    } finally { off(); }
  });

  test('a role answered only through the config prototype is not read (own keys only)', () => {
    const inherited = Object.create({ review: [GROK] }) as Record<string, string[]>;
    const review = resolveRoleProviderChain('review', { config: { llm: { roleProviderChains: inherited } }, isAvailable: ALL, grokQuota: grokAt(10) });
    expect([review.source, review.candidates.map((c) => c.model)]).toEqual(['default', [TERRA, GROK, QWEN]]);
    const constructorKey = resolveRoleProviderChain('review', { config: { llm: { roleProviderChains: JSON.parse('{"constructor":["grok-4.7"]}') } }, isAvailable: ALL, grokQuota: grokAt(10) });
    expect(constructorKey.source).toBe('default');
  });

  test('config override replaces the default chain for that role only', () => {
    const config = { llm: { roleProviderChains: { review: [GROK] } } };
    const review = resolveRoleProviderChain('review', { config, isAvailable: ALL, grokQuota: grokAt(10) });
    expect([review.source, review.candidates.map((c) => c.model)]).toEqual(['config', [GROK]]);
    const judgement = resolveRoleProviderChain('judgement', { config, isAvailable: ALL, grokQuota: grokAt(10) });
    expect([judgement.source, judgement.candidates.map((c) => c.model)]).toEqual(['default', [TERRA, GROK, QWEN]]);
  });

  test.each(['pod', 'hq'] as const)('%s Codex failure falls back with the correct quota guard', async (substrate) => {
    const root = mkdtempSync(join(tmpdir(), 'pod-role-429-'));
    const keys = ['ELANOUS_SUBSTRATE', 'OPENROUTER_API_KEY', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_CODEX_ACCOUNT'] as const;
    const prior = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const now = Date.now(), calls: string[] = [];
    try {
      setElanousConfigDir(root); process.env.ELANOUS_SUBSTRATE = substrate; process.env.OPENROUTER_API_KEY = 'fake-or';
      process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1'; delete process.env.ELANOUS_CODEX_ACCOUNT;
      writeFileSync(join(root, 'auth.json'), JSON.stringify({ providers: { 'openai-codex': { source: 'mirror', authMode: 'chatgpt',
        chatGPT: { accountId: 'fake-account' }, tokens: { accessToken: 'fake-access', refreshToken: '', refresh_token: '', expiresAt: now + 3600_000 },
        lease: { leaseId: 'lease-fake', kind: 'oauth', provider: 'codex', owner: 'mshq', issuedAt: now, expiresAt: now + 3600_000 } } } }));
      clearLaunchRoleLlmOverrides();
      setUserConfigOverlay(config => ({ ...config, roleLlm: {}, roleModelTiers: {}, roleModels: { review: TERRA }, llm: { ...config.llm, provider: substrate === 'pod' ? 'openrouter' : 'openai-codex', apiKey: 'sk-or-fake', roleProviderChains: { judgement: [TERRA, QWEN] } } }));
      const fakeStream = (async (_messages: unknown, _chunk: unknown, opts: { model?: string }) => {
        calls.push(opts.model ?? 'none'); if (opts.model === TERRA) throw new Error(substrate === 'pod' ? 'HTTP 429' : 'request timed out'); return 'VERDICT: PASS';
      }) as unknown as typeof streamLLM;
      process.env.ELANOUS_SUBSTRATE = 'pod';
      const seams = await buildDefaultSelfImplementSeams(planDevPipeline({ input: { text: 'lease quota' } }), { toolReviewerRate: 0, streamLLM: fakeStream });
      if (substrate === 'hq') delete process.env.ELANOUS_SUBSTRATE; else process.env.ELANOUS_SUBSTRATE = substrate;
      expect(await seams.judgmentCallLLM!({ prompt: 'first' } as never)).toBe('VERDICT: PASS');
      if (substrate === 'pod') expect(await seams.judgmentCallLLM!({ prompt: 'second' } as never)).toBe('VERDICT: PASS');
      expect(calls).toEqual(substrate === 'pod' ? [TERRA, QWEN, QWEN] : [TERRA, QWEN]);
    } finally {
      resetElanousConfigDir(); setUserConfigOverlay(null);
      for (const key of keys) { if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key]; }
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('outermost Pod seams: without a Codex lease, review·recovery·judgement explicitly fall back to Luna', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'elanous-pod-role-chain-'));
    const prior = { substrate: process.env.ELANOUS_SUBSTRATE, openrouter: process.env.OPENROUTER_API_KEY };
    const calls: string[] = [];
    const reviewDone: Array<Record<string, unknown>> = [];
    const off = debug.registerSink({ name: `pod-role-chain-${repo}`, emit: ({ category, event, data }) => {
      if (category === 'self-implement' && event === 'review.done') reviewDone.push(data as Record<string, unknown>);
    } });
    try {
      clearLaunchRoleLlmOverrides();
      process.env.ELANOUS_SUBSTRATE = 'pod';
      process.env.OPENROUTER_API_KEY = 'test-pod-openrouter-key';
      setUserConfigOverlay((config) => ({ ...config, roleLlm: {},
        llm: { ...config.llm, roleProviderChains: { review: [GLM, QWEN], judgement: [GLM], recovery: [GLM] } },
      }));
      const fakeStream = (async (messages: unknown, _onChunk: unknown, opts: { model?: string }) => {
        calls.push(opts.model ?? 'none');
        // escalation-triage 호출(seams.ts 전용 머리글 «트리아지 판정자»)만 TRIAGE 판정문을 반환 —
        // 나머지(review·judgement)는 VERDICT 를 돌려준다. 임대 없음 시 역할은 luna로 폴백한다.
        const prompt = JSON.stringify(messages ?? '');
        return prompt.includes('트리아지 판정자') ? 'TRIAGE: pod fallback uses luna without a lease' : 'VERDICT: PASS';
      }) as unknown as typeof streamLLM;
      const seams = await buildDefaultSelfImplementSeams(planDevPipeline({ input: { text: 'pod role chain' } }), {
        toolReviewerRate: 0,
        streamLLM: fakeStream,
        reviewScopeDiff: async () => 'diff --git a/changed.ts b/changed.ts\n+export const changed = true;\n',
      });
      const review = await seams.reviewDiff!(repo, { goal: 'pod role chain' });
      expect(review.reviewed).toBe(true);
      expect([...new Set(calls)]).toEqual([QWEN]);
      const reviewCalls = calls.length;
      expect(reviewDone.at(-1)).toMatchObject({ reviewerProvider: 'openrouter', reviewerModel: QWEN });
      const triage = await seams.diagnose!({
        runId: 'run-pod-role-chain', note: 'gate failed', kind: 'gate', round: 1, cwd: repo,
        goal: 'goal acceptance', history: [], effectiveMax: 1, purpose: 'escalation-triage',
      });
      // 임대가 없으므로 복구도 Luna로 폴백한다.
      // diagnose 계약상 TRIAGE: 로 시작하는 판정문만 통과한다(seams.ts:3181).
      expect(triage).toBe('TRIAGE: pod fallback uses luna without a lease');
      expect(calls.slice(reviewCalls)).toEqual([QWEN]);
      // 판정 사슬도 임대가 없으므로 Luna를 사용한다(HQ 는 기존 거부 유지).
      await expect(seams.judgmentCallLLM!({ prompt: 'BUDGET?' } as never)).resolves.toBe('VERDICT: PASS');
      expect(calls.slice(reviewCalls)).toEqual([QWEN, QWEN]);
    } finally {
      off();
      for (const [key, value] of [['ELANOUS_SUBSTRATE', prior.substrate], ['OPENROUTER_API_KEY', prior.openrouter]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      setUserConfigOverlay(null);
      clearLaunchRoleLlmOverrides();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('ACP-BIN-RESOLVE — blocked binary classification, safe reviewer fallback, and fail-closed exhaustion', () => {
  const cct = { provider: 'claude-acp' as const, executor: 'cct' as const };
  const proxyEnv = 'export ANTHROPIC_BASE_URL="http://localhost:3456"\n';
  const baseEnv = { PATH: '/nonexistent-empty-bin', NODE_ENV: 'test' };

  test('uses installed node_modules/.bin binary when absent from PATH', async () => {
    const root = mkdtempSync(join(tmpdir(), 'acp-fallback-nm-'));
    try {
      const nmBin = join(root, 'node_modules', '.bin');
      mkdirSync(nmBin, { recursive: true });
      const binPath = join(nmBin, 'claude-agent-acp');
      writeFileSync(binPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const runStatus = (_c: string, args: string[]) => args[0] === 'env'
        ? { status: 0, stdout: proxyEnv }
        : { status: 0, stdout: JSON.stringify({ currentAccount: 'a', accounts: [{ name: 'a', type: 'oauth', status: 'active', disabled: false, quota: { unified5h: 0.2, unified7d: 0.1 } }] }) };

      // 215dfae339: the installed package wins over cwd; isolate both roots.
      const deps = { runStatus, cwd: root,
        resolveBin: (spec: Parameters<typeof resolveAcpBinPath>[0], env: Readonly<Record<string, string | undefined>>) =>
          resolveAcpBinPath(spec, { env, cwd: root, packageRoot: root, configuredPath: null }),
      };
      const avail = subscriptionReviewerAvailability(cct, 60, baseEnv, deps);
      expect(avail.blocked).toBeUndefined();
      expect(avail.spawn?.resolvedCommand).toBe(binPath);
      expect(avail.spawn?.binResolution).toMatchObject({ ok: true, status: 'installed-node-modules', path: binPath });

      let usedAcp = false;
      let usedDefault = false;
      const result = await runSubscriptionReviewer(
        cct, 60, 'review',
        async () => { usedDefault = true; return 'VERDICT: PASS'; },
        async () => { usedAcp = true; return 'VERDICT: PASS\nMUST-FIX:\n'; },
        baseEnv,
        deps,
      );
      expect(usedAcp).toBe(true);
      expect(usedDefault).toBe(false);
      expect(result).toContain('VERDICT: PASS');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('distinguishes missing vs non-executable as blocked and transitions to approved fallback reviewer', async () => {
    const missingAvail = subscriptionReviewerAvailability(cct, 60, baseEnv, {
      checkSubscription: () => true,
      usedPercent: () => 10,
      resolveBin: () => ({ ok: false, path: 'claude-agent-acp', status: 'binary-missing', reason: 'default', detail: 'missing in node_modules and PATH' }),
    });
    expect(missingAvail.spawn).toBeUndefined();
    expect(missingAvail.blocked).toBe('binary-missing');
    expect(missingAvail.reason).toContain('blocked(binary-missing)');

    const nonExecAvail = subscriptionReviewerAvailability(cct, 60, baseEnv, {
      checkSubscription: () => true,
      usedPercent: () => 10,
      resolveBin: () => ({ ok: false, path: 'claude-agent-acp', status: 'binary-not-executable', reason: 'default', detail: 'chmod 0644 not executable' }),
    });
    expect(nonExecAvail.spawn).toBeUndefined();
    expect(nonExecAvail.blocked).toBe('binary-not-executable');
    expect(nonExecAvail.reason).toContain('blocked(binary-not-executable)');

    let acpCalls = 0;
    const fallbackOnMissing = await runSubscriptionReviewer(
      cct, 60, 'review',
      async () => 'VERDICT: PASS\nMUST-FIX:\n',
      async () => { acpCalls += 1; return 'NEVER'; },
      baseEnv,
      {
        checkSubscription: () => true,
        usedPercent: () => 10,
        resolveBin: () => ({ ok: false, path: 'claude-agent-acp', status: 'binary-missing', reason: 'default', detail: 'not installed' }),
      },
    );
    expect(acpCalls).toBe(0);
    expect(fallbackOnMissing).toContain('[reviewer fallback: blocked(binary-missing)');

    const fallbackOnNonExec = await runSubscriptionReviewer(
      cct, 60, 'review',
      async () => 'VERDICT: WARN\nMUST-FIX:\n',
      async () => { acpCalls += 1; return 'NEVER'; },
      baseEnv,
      {
        checkSubscription: () => true,
        usedPercent: () => 10,
        resolveBin: () => ({ ok: false, path: 'claude-agent-acp', status: 'binary-not-executable', reason: 'default', detail: 'permission denied' }),
      },
    );
    expect(acpCalls).toBe(0);
    expect(fallbackOnNonExec).toContain('[reviewer fallback: blocked(binary-not-executable)');
  });

  test('fails closed and never treats unreviewed output as success when all alternatives fail or return empty', async () => {
    const blockedDeps = {
      checkSubscription: () => true,
      usedPercent: () => 10,
      resolveBin: () => ({ ok: false, path: 'claude-agent-acp', status: 'binary-missing' as const, reason: 'default' as const, detail: 'missing' }),
    };
    await expect(runSubscriptionReviewer(
      cct, 60, 'review',
      async () => '   ',
      async () => 'NEVER',
      baseEnv,
      blockedDeps,
    )).rejects.toThrow('review blocked (blocked(binary-missing)');

    await expect(runSubscriptionReviewer(
      cct, 60, 'review',
      async () => { throw new Error('fallback provider unavailable'); },
      async () => 'NEVER',
      baseEnv,
      blockedDeps,
    )).rejects.toThrow('fallback provider unavailable');
  });

  test('classifyReviewProviderFailure and runReviewWithFallback classify missing vs non-executable and switch cleanly', async () => {
    expect(classifyReviewProviderFailure('ACP_BIN_BLOCKED(binary-missing): claude-agent-acp not found')).toBe('binary-missing');
    expect(classifyReviewProviderFailure('acp spawn failed: spawn claude-agent-acp ENOENT')).toBe('binary-missing');
    expect(classifyReviewProviderFailure('ACP_BIN_BLOCKED(binary-not-executable): chmod 0644')).toBe('binary-not-executable');
    expect(classifyReviewProviderFailure('acp spawn failed: spawn claude-agent-acp EACCES')).toBe('binary-not-executable');

    const attempts = [
      { ...C, label: 'primary-acp' },
      { ...B, label: 'fallback-grok' },
    ];
    const events: Array<{ event: string; afterReason?: string }> = [];
    const switched = await runReviewWithFallback(
      attempts,
      async (attempt) => {
        if (attempt.label === 'primary-acp') throw new Error('ACP_BIN_BLOCKED(binary-not-executable): not executable');
        return 'VERDICT: PASS';
      },
      (event, data) => { events.push({ event, afterReason: data.afterReason }); },
    );
    expect(switched.used.label).toBe('fallback-grok');
    expect(switched.text).toBe('VERDICT: PASS');
    expect(events.some(e => e.event === 'fallback' && e.afterReason === 'binary-not-executable')).toBe(true);

    // Exhausted when fallback also fails -> throws (never unreviewed PASS).
    await expect(runReviewWithFallback(
      attempts,
      async (attempt) => {
        if (attempt.label === 'primary-acp') throw new Error('ACP_BIN_BLOCKED(binary-missing): missing');
        throw new Error('Grok unavailable: credentials unavailable');
      },
    )).rejects.toThrow('credentials unavailable');
  });
});

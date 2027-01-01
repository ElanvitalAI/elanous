// PAID-FALLBACK-SWITCH-IN-POD — `fallback_credits` decides a real turn, on the host and inside a Pod child alike.
// Real streamLLMWithTools, candidate router, policy pack, Pod snapshot and config loader. Only the vendors' streams are synthetic: the
// subscriptions refuse, the paid one answers. C1: switch on = both subscriptions first, then credits, said on screen and in the log;
// switch off = no paid call, also in a Pod child that has no policy file. An overloaded subscription follows the same rule.
import { spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveBrainDoor } from '../../../kit/brain-door/live.js';
import * as brainHook from '../../../kit/brain-door/llm-hook.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { paidFallbackAllowed } from '../../../kit/resource-facts/paid-provider.js';
import { PROVIDERS, streamLLMWithTools, type LLMProvider } from '../../../llm.js';
import { acpLlmProviderForModel, _setAcpLlmInnerProviderForTest } from '../../../llm/acp-llm/route.js';
import { OverloadFailoverError } from '../../../session-runtime/retry-api.js';
import { buildPodConfigSnapshot } from '../../../task-orchestrator/surfaces/pod-config-snapshot.js';
import { podJobManifest } from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import { getUserConfig, resetUserConfig } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ENV = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'ELANOUS_CONFIG_PATH', 'ELANOUS_SUBSTRATE', 'ELANOUS_POD_NAME', 'ELANOUS_PAID_FALLBACK', 'ELANOUS_LLM_MODE',
  'OPENROUTER_API_KEY', 'ZAI_API_KEY', 'XAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_HOME'] as const;
const FROM = 'openai-codex', THEN = 'acp:agy', PAID = 'openrouter';
type Seen = { calls: string[]; screen: string; paidEvents: unknown[]; answer: string };

async function turn(refusal: () => Error, start = FROM, agyAnswers = false): Promise<Seen> {
  const calls: string[] = [], screen: string[] = [], paidEvents: unknown[] = [];
  const undo: Array<() => void> = [];
  const hold = <T extends { mockRestore(): void }>(s: T): T => { undo.push(() => s.mockRestore()); return s; };
  const speaks = (name: string, fails: boolean) => async function* () {
    calls.push(name);
    if (fails) throw refusal();
    yield { type: 'text' as const, delta: 'answered' };
  };
  for (const [name, p] of Object.entries(PROVIDERS as Record<string, LLMProvider>)) {
    hold(spyOn(p, 'available')).mockReturnValue(name === FROM || name === PAID);
    if (name === FROM || name === PAID) hold(spyOn(p, 'streamChat')).mockImplementation(speaks(name, name === FROM) as never);
  }
  _setAcpLlmInnerProviderForTest('agy', { name: 'agy', defaultModel: 'fixture', available: () => true, streamChat: speaks(THEN, true) } as unknown as LLMProvider);
  _setAcpLlmInnerProviderForTest('claude', { name: 'claude', available: () => false } as unknown as LLMProvider);
  undo.push(() => { _setAcpLlmInnerProviderForTest('agy', null); _setAcpLlmInnerProviderForTest('claude', null); });
  if (start === 'grok') {
    hold(spyOn(PROVIDERS.grok!, 'available')).mockReturnValue(true);
    hold(spyOn(PROVIDERS.grok!, 'streamChat')).mockImplementation(speaks('grok', true) as never);
  }
  if (start === 'acp:claude') _setAcpLlmInnerProviderForTest('claude', { name: 'claude', defaultModel: 'fixture', available: () => true, streamChat: speaks('acp:claude', true) } as unknown as LLMProvider);
  if (agyAnswers) _setAcpLlmInnerProviderForTest('agy', { name: 'agy', defaultModel: 'fixture', available: () => true, streamChat: speaks(THEN, false) } as unknown as LLMProvider);
  hold(spyOn(liveBrainDoor(), 'holdNow')).mockReturnValue(null);
  hold(spyOn(brainHook, 'reportLlmProviderFailure')).mockImplementation(() => {}); // synthetic refusals are not facts of this host
  const log = debug.log.bind(debug);
  hold(spyOn(debug, 'log')).mockImplementation(((area: string, event: string, data?: Record<string, unknown>, o?: never) => {
    if (area === 'llm.router' && data && 'paid' in data) paidEvents.push([event, data.blockedProvider, data.fallbackProvider, data.paid]);
    return log(area, event, data as never, o);
  }) as never);
  try {
    const answer = await streamLLMWithTools([{ role: 'user', content: 'hello' }], { onText: () => {}, onStatus: (s: string) => { screen.push(s); } } as never,
      { initialProvider: start.startsWith('acp:') ? acpLlmProviderForModel(`${start.slice(4)}:`)! : PROVIDERS[start], tools: [], use: 'implement' } as never).then(r => typeof r === 'string' ? r : JSON.stringify(r), e => `stopped: ${(e as Error).name} ${(e as Error).message}`);
    return { calls, screen: screen.join('\n'), paidEvents, answer };
  } finally { for (const u of undo.reverse()) u(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAID-FALLBACK-SWITCH-IN-POD',
  title: 'The credits switch decides a real turn, on the host and inside a Pod child',
  run: async () => {
    const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
    const root = mkdtempSync(join(tmpdir(), 'paid-pod-'));
    const reset = (): void => { resetUserConfig(); resetLlmAccountPackCache(); };
    try {
      for (const k of ENV) delete process.env[k];
      Object.assign(process.env, { ELANOUS_LLM_MODE: 'real', CODEX_HOME: join(root, '.codex') });
      const config = { llm: { provider: 'auto', fallbackChain: ['codex-credits', 'openrouter'] } };
      const place = (name: string, body: unknown): void => {
        mkdirSync(join(root, name), { recursive: true });
        writeFileSync(join(root, name, 'config.json'), JSON.stringify(body));
        setElanousConfigDir(join(root, name));
        process.env.ELANOUS_CONFIG_PATH = join(root, name, 'config.json');
        reset();
      };
      const red: string[] = [];
      const host = (credits: boolean): void => {
        for (const k of ['ELANOUS_SUBSTRATE', 'ELANOUS_POD_NAME']) delete process.env[k];
        process.env.ELANOUS_PAID_FALLBACK = '1'; // a test process pays only when its starter says so; the brains here are synthetic
        process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(root, 'overlay.yaml');
        writeFileSync(join(root, 'overlay.yaml'), `fallback_credits: ${credits}\n`);
        place('host', config);
      };
      // The caller's own environment asks for credits both ways it can (`armEnv`, `passEnv`): the host's answer must be the only one in the Job.
      // What a Pod child has: the Job's environment and the snapshot of this host's config, no policy file. An image with a config of its
      // own keeps that one (`own`), here one that asks for credits.
      const pod = (kind: 'snapshot' | 'own' | 'silent'): void => {
        const snapshot = JSON.parse(buildPodConfigSnapshot(getUserConfig(), { steps: ['codex-credits', 'openrouter'], overage: 'stop', worktreeAddTimeoutSec: 1200 }).configJson);
        const job = podJobManifest({ name: 'j', namespace: 'n', image: 'i', repoUrl: 'r', args: [], passEnv: ['ELANOUS_PAID_FALLBACK'], armEnv: { ELANOUS_PAID_FALLBACK: '1' }, deadlineSeconds: 60, paidFallback: paidFallbackAllowed() }) as
          { spec: { template: { spec: { containers: Array<{ env: Array<{ name: string; value?: string }> }> } } } };
        const answers = job.spec.template.spec.containers[0]!.env.filter(e => e.name === 'ELANOUS_PAID_FALLBACK');
        if (answers.length !== 1) red.push(`the Job names ELANOUS_PAID_FALLBACK ${answers.length} times`);
        // `own`: the image also brings a policy file that allows credits.
        if (kind === 'own') writeFileSync(join(root, 'overlay.yaml'), 'fallback_credits: true\n'); else delete process.env.LLM_ACCOUNT_POLICY_OVERLAY;
        delete process.env.ELANOUS_PAID_FALLBACK;
        for (const e of job.spec.template.spec.containers[0]!.env) if (e.name === 'ELANOUS_SUBSTRATE' || (e.name === 'ELANOUS_PAID_FALLBACK' && kind !== 'silent')) process.env[e.name] = e.value;
        place('pod', kind === 'own' ? { llm: { ...config.llm, fallbackCredits: true } } : { ...snapshot, llm: { ...snapshot.llm, provider: 'auto' } });
      };
      const quota = (): Error => Object.assign(new Error('429 usage_limit_reached: quota exhausted'), { status: 429 });
      const overload = (): Error => new OverloadFailoverError({ provider: FROM, status: 529, kind: 'overloaded', streak: 3 } as never);
      const out: Record<string, Seen> = {};
      for (const [name, credits, inPod, why] of [['host on', true, false, quota], ['host off', false, false, quota], ['pod on', true, 'snapshot', quota],
        ['pod off', false, 'snapshot', quota], ['pod with its own config, on', true, 'own', quota], ['pod with its own config, off', false, 'own', quota],
        ['pod without its host\'s answer', false, 'silent', quota], ['overload on', true, false, overload], ['overload off', false, false, overload]] as const) {
        host(credits);
        if (inPod) pod(inPod);
        const got = out[name] = await turn(why);
        const want = credits ? [FROM, THEN, PAID] : [FROM, THEN];
        if (JSON.stringify([...new Set(got.calls)]) !== JSON.stringify(want)) red.push(`${name}: called ${got.calls.join(' → ')}`);
        const paidSaid = got.paidEvents.some(e => JSON.stringify((e as unknown[]).slice(1)) === JSON.stringify([THEN, PAID, true]));
        if (why === overload && !got.paidEvents.some(e => JSON.stringify(e) === JSON.stringify(['overload-failover', FROM, THEN, false]))) red.push(`${name}: the overload switch is not logged as free: ${JSON.stringify(got.paidEvents)}`);
        if (credits !== paidSaid) red.push(`${name}: the log ${paidSaid ? 'says' : 'does not say'} the turn started to cost money`);
        if (credits !== got.screen.includes(`유료 ${PAID}`)) red.push(`${name}: screen «${got.screen}»`);
        if (credits !== (got.answer.includes('answered'))) red.push(`${name}: ended with ${got.answer.slice(0, 80)}`);
      }
      for (const credits of [false, true]) for (const inPod of [false, true]) {
        for (const start of ['acp:agy', 'acp:claude', 'grok']) {
          host(credits);
          if (inPod) pod('snapshot');
          const name = `${inPod ? 'pod' : 'host'} ${credits ? 'on' : 'off'} ${start}`;
          const got = out[name] = await turn(quota, start);
          if (got.calls[0] !== start) red.push(`${name}: expected first call ${start}, observed ${got.calls.join(' → ') || 'none'}`);
          if (got.calls.includes(PAID)) red.push(`${name}: expected zero ${PAID} calls, observed ${got.calls.join(' → ')}`);
        }
        host(credits);
        if (inPod) pod('snapshot');
        const name = `${inPod ? 'pod' : 'host'} ${credits ? 'on' : 'off'} partial failure`;
        const got = out[name] = await turn(quota, FROM, true);
        if (JSON.stringify(got.calls) !== JSON.stringify([FROM, THEN])) red.push(`${name}: expected ${FROM} → ${THEN}, observed ${got.calls.join(' → ') || 'none'}`);
        if (!got.answer.includes('answered')) red.push(`${name}: expected subscription answer, observed ${got.answer}`);
      }
      return red.length ? simWorldFailure(`${red.join(' · ')}\n${JSON.stringify(out)}`) : { ok: true };
    } finally {
      resetElanousConfigDir();
      for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      reset();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];

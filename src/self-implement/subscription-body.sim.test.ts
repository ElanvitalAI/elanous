// SUBSCRIPTION-BODY-NEVER-PAYS. S: the fleet gives a body a subscription (`hq:agy`) and names openrouter beside it, for the relay's spare.
// Q: does any step of that body then spend credits? 12-22: the supervisor, the review, the escalation and a refused relay turn all did.
// A: every step thinks with the body's own ref, a refused turn waits or goes to another subscription, and with none left the run stops with
// the reason. A body that was given a paid model keeps its paid steps. All brains here are synthetic.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ControlObservation } from '../autopilot/pty-control-loop.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { accountPinFor, loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import { relayPin } from '../kit/fleet-conductor/account-pin.js';
import { streamLLM } from '../llm.js';
import { acpLlmProviderForModel } from '../llm/acp-llm/route.js';
import { _resetRelayClientForTest, makeHqRelayProvider } from '../llm/brain-relay/client.js';
import type { LLMProvider } from '../llm/types.js';
import { buildDefaultSelfImplementSeams, planDevPipeline } from '../self-dev/dev-pipeline.js';
import { clearLaunchRoleLlmOverrides, ROLE_MODEL_DEFAULTS, resolveRoleLlm, setUserConfigOverlay } from '../user-config.js';
import { runHeadlessGoalLoopPty } from './headless-elanous-driver.js';
import { createSelfImplementControlBrain, defaultSeams } from './seams.js';
import { COMPLETION_MARKER } from './completion-marker.js';
import { decideInterventionStep } from './intervention-step.js';

const OWN = 'hq:agy', PAID = 'moonshotai/kimi-k3', ABOVE = 'openrouter/openai/gpt-6.1-sol'; // ABOVE = the paid step this scene puts over PAID
const KEYS = ['ELANOUS_LLM_PROVIDER', 'ELANOUS_LLM_MODEL', 'ELANOUS_BRAIN_RELAY_URL', 'ELANOUS_BRAIN_RELAY_FALLBACK_MODEL', 'ELANOUS_BRAIN_RELAY_TOKEN',
  'ELANOUS_PAID_FALLBACK', 'OPENROUTER_API_KEY', 'ELANOUS_ESCALATE_MODEL', 'ELANOUS_ESCALATE_PROVIDER', 'ELANOUS_SELFDEV_ESCALATE_CHILD', 'ELANOUS_SUBSTRATE', 'ELANOUS_POD_NAME',
  'ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE']; // a fake switch another file left on would answer in the relay's place
const before = new Map(KEYS.map(k => [k, process.env[k]] as const)), realFetch = globalThis.fetch;
const once = 1, few = 5; // seconds of the scenes' own clock
let root = '';
const seen: string[] = [];
const asPaid = seen.filter.bind(seen, (u: string) => /openrouter/i.test(u));

/** The env the conductor really puts on a relayed body, and the config that env makes. */
function place(model: string): void {
  const pin = relayPin(loadFleetConductorPolicy().placement.account.preemptible, provider => ({ verdict: 'credits', provider, model: 'z-ai/glm-5.3', why: 'x' }),
    model === OWN ? { url: 'http://100.64.0.9:7841', backend: 'agy', why: 'up' } : undefined).env!;
  Object.assign(process.env, pin, { ELANOUS_LLM_MODEL: model, OPENROUTER_API_KEY: 'synthetic', ELANOUS_BRAIN_RELAY_TOKEN: 'synthetic', ELANOUS_SELFDEV_ESCALATE_CHILD: `${PAID}=${ABOVE}` });
  setUserConfigOverlay(c => ({ ...c, roleLlm: {}, roleModels: undefined, roleModelTiers: undefined,
    llm: { ...c.llm, provider: 'openrouter', model, reviewFallbackModels: ['openrouter/openai/gpt-6-luna'] } }) as typeof c);
}
beforeEach(() => {
  for (const k of KEYS) delete process.env[k];
  root = mkdtempSync(join(tmpdir(), 'subscription-body-')); setElanousConfigDir(root); clearLaunchRoleLlmOverrides(); _resetRelayClientForTest(); seen.length = 0;
});
afterEach(() => {
  globalThis.fetch = realFetch; setUserConfigOverlay(null); resetElanousConfigDir(); rmSync(root, { recursive: true, force: true });
  for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

const observation: ControlObservation = { screen: 'working', state: 'working', step: 0, changed: true, sameScreenMs: 0,
  intervention: decideInterventionStep({ screen: 'working', previous: null, stopAfterSameScreens: 2, descriptor: { controlStance: 'owned' } }) };
async function supervisor(): Promise<string> {
  let asked = '';
  await createSelfImplementControlBrain({ goal: 'g', stream: async (_m, _c, o) => { asked = o?.model ?? ''; return '{"action":"wait"}'; } }).decide(observation);
  return asked;
}
async function reviewCalls(): Promise<{ model?: string; provider?: string }[]> {
  const calls: { model?: string; provider?: string }[] = [];
  const seams = await buildDefaultSelfImplementSeams(planDevPipeline({ input: { text: 'g' } }), { toolReviewerRate: 0,
    streamLLM: (async (_m: unknown, _c: unknown, o: { model?: string; provider?: LLMProvider }) => { calls.push({ model: o.model, provider: o.provider?.name }); throw new Error('503 overloaded'); }) as unknown as typeof streamLLM,
    reviewScopeDiff: async () => 'diff --git a/a.ts b/a.ts\n+export const a = 1;\n' });
  await seams.reviewDiff!(root, { goal: 'g', runId: 'run-x' }).catch(() => null);
  return calls;
}
async function childEnv(o: Partial<Parameters<typeof runHeadlessGoalLoopPty>[0]>): Promise<Record<string, string>> {
  let env: Record<string, string> = {};
  await runHeadlessGoalLoopPty({ binRoot: '/tmp/repo', cwd: '/tmp/worktree', featurePrompt: 'x', maxWaitSec: once, maxHardWaitSec: once, pollMs: 1, activityGraceSec: 100, ptyAvailable: () => true,
    spawn: ((s: { env: Record<string, string> }) => { env = s.env; return pty(); }) as never, escalateTier: 'sol', ...o });
  return env;
}
const pty = (killed: { n: number } = { n: 0 }) => ({ id: 'p', write: () => {}, renderScreen: async () => 'working', renderScreenPng: async () => null, snapshot: () => 'working',
  drainDelta: () => '', isAlive: () => true, canWrite: () => true, exitCode: null, kill: () => { killed.n++; } });

test('1 supervisor · 2 review: both think with the body\'s own subscription, and a failed review asks no paid model', async () => {
  place(OWN);
  expect(await supervisor()).toBe(OWN);
  for (const role of Object.keys(ROLE_MODEL_DEFAULTS) as (keyof typeof ROLE_MODEL_DEFAULTS)[]) expect(resolveRoleLlm(role).model).toBe(OWN);
  const calls = await reviewCalls();
  expect(calls[0]).toEqual({ model: OWN, provider: 'acp:hq' });
  expect(calls.filter(c => c.provider === 'openrouter' || c.model?.startsWith('openrouter/'))).toEqual([]);
});

test('3 escalation: a subscription brain has no paid step above it, whoever named it', async () => {
  const none = (env: Record<string, string>) => expect(Object.keys(env).filter(k => /^ELANOUS_ESCALATE_(MODEL|PROVIDER)$/.test(k))).toEqual([]);
  place(OWN);
  none(await childEnv({}));
  none(await childEnv({ childLlm: { provider: 'openrouter', model: PAID, source: 'flag' }, relayBodyEnv: () => ({ ELANOUS_LLM_MODEL: OWN }) }));
  none(await childEnv({ childLlm: { provider: 'openrouter', model: 'agy:gemini-4-neon-high', source: 'flag' }, relayBodyEnv: () => ({}) }));
});

/** One relayed turn through the shipped client, and with no clock of its own through the shipped router too; HQ answers with `answers` in order (the last one repeats). */
async function relayed(answers: { status: number; code?: string }[], clock?: { t: number }) {
  let n = 0;
  const hq = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input); seen.push(url);
    if (/openrouter/i.test(url)) return Response.json({ choices: [{ message: { content: 'paid' } }] });
    const a = answers[Math.min(n++, answers.length - 1)]!;
    return a.status === 200 ? new Response('{"admitted":{"backend":"agy","ref":"agy:x"}}\n{"event":{"type":"text","delta":"answer"}}\n{"done":{}}\n', { headers: { 'content-type': 'application/x-ndjson' } })
      : Response.json({ error: { code: a.code, detail: a.code } }, { status: a.status });
  }) as unknown as typeof fetch;
  globalThis.fetch = hq;
  const waits: number[] = [];
  let text = '', error = '';
  try {
    if (!clock) text = await streamLLM([{ role: 'user', content: 'go' }], () => {}, { model: OWN, provider: acpLlmProviderForModel(OWN)! } as Parameters<typeof streamLLM>[2]);
    else for await (const e of makeHqRelayProvider('agy', { fetch: hq, capsuleBase: () => 'sim', now: () => clock.t, sleep: async ms => { waits.push(ms); clock.t += ms; } })
      .streamChat!([{ role: 'user', content: 'go' }], { model: OWN })) if (e.type === 'text') text += e.delta;
  } catch (e) { error = String((e as Error).message); }
  return { text, error, waits, turns: n };
}

test('4 relay: «this body\'s seat is taken» is waited for and asked again, then answered by the same subscription', async () => {
  place(OWN);
  const r = await relayed([{ status: 409, code: 'capsule-busy' }, { status: 409, code: 'capsule-busy' }, { status: 200 }], { t: Date.now() });
  expect(r).toMatchObject({ text: 'answer', error: '', turns: 3 });
  expect(r.waits).toHaveLength(2);
  expect(asPaid()).toEqual([]);
});

test('4 relay: a seat that never frees, or an empty window with no other subscription, stops with the reason and spends nothing', async () => {
  place(OWN);
  const busy = await relayed([{ status: 409, code: 'capsule-busy' }], { t: Date.now() });
  expect(busy.text).toBe(''); expect(busy.error).toContain('capsule-busy'); expect(busy.waits.slice(1)).not.toEqual([]);
  const quota = await relayed([{ status: 429, code: 'quota' }]);
  expect(quota.text).toBe(''); expect(quota.error).toMatch(/quota/);
  expect(asPaid()).toEqual([]);
});

test('a supervisor that cannot be asked stops the run with its reason; a slow or broken answer is still «wait»', async () => {
  place(OWN);
  const brain = (message: string) => createSelfImplementControlBrain({ goal: 'g', stream: async () => { throw new Error(message); } });
  await expect(brain('API 401: Missing Authentication header').decide(observation)).rejects.toThrow('supervisor brain-call-failed: API 401');
  await expect(brain('brain relay quota: window empty · usage limit').decide(observation)).rejects.toThrow('supervisor brain-call-failed');
  for (const passing of ['503 overloaded', 'brain timeout', 'brain relay capsule-busy: seat taken'])
    expect(await brain(passing).decide(observation)).toEqual({ action: 'wait' });
  const killed = { n: 0 }, lines: string[] = [];
  let t = 2_000;
  const r = await runHeadlessGoalLoopPty({ binRoot: '/tmp/repo', cwd: '/tmp/worktree', featurePrompt: 'x', maxWaitSec: few, maxHardWaitSec: few, pollMs: 1, activityGraceSec: 100,
    nowMs: () => (t += 300_000), ptyAvailable: () => true, spawn: (() => pty(killed)) as never, brain: brain('API 401: Missing Authentication header'), onSurfaceProgress: l => { lines.push(l); } });
  expect(r).toMatchObject({ exitReason: 'supervisor-gone', reachedCompletion: false, supervisorGone: expect.stringContaining('API 401') });
  expect(killed.n).not.toBe(0);
  expect(lines.join('\n')).toContain('supervisor brain-call-failed');
});

test('the supervisor is gone while the child says it is done and exits 0: the run still fails with the reason', async () => {
  place(OWN);
  const cwd = mkdtempSync(join(tmpdir(), 'subscription-tree-'));
  try {
    execFileSync('git', ['init', '-q', cwd]);
    let t = 2_000;
    let ran: Awaited<ReturnType<typeof runHeadlessGoalLoopPty>> | undefined;
    const seams = defaultSeams({ ptyAvailable: () => true, runHeadlessGoalLoopPty: async o => {
      writeFileSync(join(cwd, 'made.ts'), 'export const made = 1;\n');
      const child = { ...pty(), exitCode: 0, snapshot: () => `working\n${COMPLETION_MARKER}\n` };
      return ran = await runHeadlessGoalLoopPty({ ...o, maxWaitSec: few, maxHardWaitSec: few, pollMs: 1, activityGraceSec: 100, nowMs: () => (t += 300_000), ptyAvailable: () => true,
        spawn: (() => child) as never, brain: createSelfImplementControlBrain({ goal: 'g', stream: async () => { throw new Error('API 401: Missing Authentication header'); } }) });
    } });
    const r = await seams.implement({ cwd, feature: 'x', runId: 'run-gone' });
    expect(ran).toMatchObject({ exitReason: 'supervisor-gone', reachedCompletion: false, supervisorGone: expect.stringContaining('API 401') });
    expect(r.ok).toBe(false);
    expect(r.summary).toStartWith('supervisor brain-call-failed');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

test('a body that was given a paid model is left alone: its own steps may pay', async () => {
  place(PAID);
  expect(process.env.ELANOUS_PAID_FALLBACK).toBeUndefined();
  expect(await supervisor()).not.toMatch(/^hq:/);
  expect(resolveRoleLlm('review').provider).toBe('openrouter');
  expect((await reviewCalls())[0]).toMatchObject({ model: `openrouter/${PAID}` });
  const paid = await childEnv({ childLlm: { provider: 'openrouter', model: PAID, source: 'flag' }, relayBodyEnv: () => ({}) });
  expect(paid).toMatchObject({ ELANOUS_LLM_MODEL: PAID, ELANOUS_ESCALATE_MODEL: ABOVE, ELANOUS_ESCALATE_PROVIDER: 'openrouter' });
});

test('a login on the host itself carries the same word: a subscription never starts to pay, a paid route may', () => {
  const pin = (route: string, payer: string) => accountPinFor(false, loadFleetConductorPolicy().placement.account, () => { throw new Error('unused'); }, undefined,
    { door: 'native', route, payer, agent: payer, pace: 1, why: 'x' } as never).env?.ELANOUS_PAID_FALLBACK;
  expect([pin('grok', 'grok'), pin('glm', 'zai'), pin('or-glm', 'openrouter')]).toEqual(['0', '0', undefined]);
});

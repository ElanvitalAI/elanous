// RELAY-SPARE-KEY-EXPIRED. S: on 12-22 four child harnesses whose brain was HQ's relay ended in a minute with no tool call, and were filed as
// «nothing to change» with a warning about the tree's age as the reason. Q: may a key the turn never asked for stop it? A: no. The lease reader,
// the fallback list, the relay client and the report below are the shipped ones; the lease, the relay and the transcript are synthetic (the
// transcript's lines are the recorded ones). Observation: `standby-key-expired`. Decision: the brain in use. Recovery: a named failure.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { _resetKeyCacheForTests, OPENROUTER_MODEL } from '../../../config.js';
import { _explainAndLogFallbackCandidatesForTest, decideProviderForConfig, getProviderForConfig, listProviders, openCircuitAlternative, streamLLMWithTools, type LLMProvider } from '../../../llm.js';
import { setUserConfigOverlay } from '../../../user-config.js';
import { debug } from '../../../debug/log.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import { getZaiApiKey, makeZaiCodingPlanProvider, ZAI_CODING_DEFAULT_MODEL, zaiStandsBy } from '../../../llm/zai-coding-plan.js';
import { StaticLeaseExpiredError, STATIC_LEASE_COPY_FORMAT, staticLeaseCopyPath, staticLeaseMetaPath } from '../../../secret/static-lease-consumer.js';
import { inspectActiveProvider } from '../../../provider-summary.js';
import { buildImplementReport } from '../../../self-implement/off-diff-evidence.js';
import type { SimWorldScenario } from '../types.js';

const SAID = `⚠️ 이 작업 트리는 origin/main보다 22개 커밋 뒤처져 있습니다 — 이미 병합된 수리를 확인하세요.
[elanous] provider: openrouter / hq:agy · not configured
❌ 자격 없음 · 정적 키 임대 만료 · zai_api_key · lease sl_x · expiresAt 2026-12-22T08:38:00.659Z`;

const COPY = 'synthetic';
/** A scene that can read a key of the machine it runs on must fail before it does anything with it, and must not say what it read. */
export function onlySyntheticKey(): void {
  let read: string | undefined;
  try { read = getZaiApiKey(); } catch { return; }
  if (read !== undefined && read !== COPY) throw new Error('a key that is not the synthetic one is in reach of this scene');
}
/** Run with a Z.ai lease (or the lease of `cacheName`) that ends at `endsAt` in an instance of its own. */
export async function withZaiLease<T>(root: string, endsAt: number, run: () => Promise<T> | T, cacheName = 'zai_api_key', id = 'zai', leaseId = 'sl_sim'): Promise<T> {
  const names = ['ELANOUS_LLM_MODE', 'ELANOUS_STATE_DIR', 'ELANOUS_KEEP_ENV_KEYS', 'ELANOUS_KEY_CACHE_DIR', 'ZAI_API_KEY', 'OPENROUTER_API_KEY'] as const, before = names.map(n => process.env[n]);
  mkdirSync(join(root, 'secrets-lease/meta'), { recursive: true, mode: 0o700 }); mkdirSync(join(root, 'secrets-lease/copies'), { recursive: true, mode: 0o700 });
  const home = realpathSync(root), copyPath = staticLeaseCopyPath(home, cacheName);
  const oldConfigDir = getElanousConfigDirOverride(), oldConfigSource = getElanousConfigDirOverrideSource();
  writeFileSync(copyPath, COPY, { mode: 0o600 });
  writeFileSync(staticLeaseMetaPath(home, cacheName), JSON.stringify({ format: STATIC_LEASE_COPY_FORMAT, leaseId, kind: 'static', id, cacheName,
    target: 'sim', issuedAt: new Date(endsAt - 3_600_000).toISOString(), expiresAt: new Date(endsAt).toISOString(), copyPath }), { mode: 0o600 });
  for (const n of names) delete process.env[n]; // no real key of this machine may be read here
  process.env.ELANOUS_LLM_MODE = 'real'; /* the real list of brains is read; no brain is called */ process.env.ELANOUS_STATE_DIR = home; process.env.ELANOUS_KEY_CACHE_DIR = join(home, 'no-cache');
  // The SimKit runner may have set a --config-dir override, which outranks STATE_DIR.
  setElanousConfigDir(home); _resetKeyCacheForTests();
  try { onlySyntheticKey(); return await run(); } finally {
    names.forEach((n, i) => { if (before[i] === undefined) delete process.env[n]; else process.env[n] = before[i]; });
    if (oldConfigDir === undefined) resetElanousConfigDir(); else setElanousConfigDir(oldConfigDir, oldConfigSource);
    _resetKeyCacheForTests();
  }
}
const said = (run: () => unknown): string => { try { return `went on: ${JSON.stringify(run())}`; } catch (e) { return `stopped: ${String((e as Error).message).slice(0, 60)}`; } };
/** One whole turn on the configured provider, with the network closed: the step that ended it, how often the provider was asked, and its words.
 *  The key is read when the provider is made, which is the first step of a turn on it. */
async function turn(config: Parameters<typeof getProviderForConfig>[0]): Promise<string> {
  const network = globalThis.fetch;
  let calls = 0, step = 'make';
  globalThis.fetch = (async () => { calls++; throw new Error('the scene has no network'); }) as unknown as typeof fetch;
  try {
    const provider = getProviderForConfig(config);
    step = 'stream';
    for await (const _ of provider.streamChat!([{ role: 'user', content: 'go' }], {} as never)) { /* nothing is expected */ }
    return `answered · ${calls} calls`;
  } catch (e) { return `stopped at ${step} · ${calls} calls · ${String((e as Error).message).slice(0, 60)}`; }
  finally { globalThis.fetch = network; }
}
const report = (transcript: string, toolCalls: number, reached = false, bootReason?: string) => { const r = buildImplementReport(transcript, { changed: false, toolCalls, reached, timedOut: false, ...(bootReason ? { bootReason } : {}) }); return { reason: r.abortReason, first: r.summary.split('\n')[0] }; };

// Enter the shipped tool loop; only the subscription's remote answer and the tool are scripted.
// The spare's lease is read by the real fallback enumeration before the first model request.
async function paidSpareTurn(root: string, cacheName: string, id: string) {
  return withZaiLease(root, Date.now() - 60_000, async () => {
    const beforeSim = process.env.ELANOUS_SIM_UNIVERSE, beforeRun = process.env.ELANOUS_UX_SIM_RUN_ID, beforeAnthropic = process.env.ANTHROPIC_API_KEY;
    delete process.env.ELANOUS_SIM_UNIVERSE; delete process.env.ELANOUS_UX_SIM_RUN_ID; delete process.env.ANTHROPIC_API_KEY; _resetKeyCacheForTests();
    const previous = setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, provider: 'auto', fallbackChain: [id === 'openrouter' ? 'openrouter' : 'zai'] } }));
    const log = debug.log, network = globalThis.fetch; const warnings: string[] = [];
    globalThis.fetch = (async () => { throw new Error('the scene has no network'); }) as unknown as typeof fetch;
    debug.log = function (category, event, data, options) {
      if (event === 'standby-key-expired') warnings.push(category);
      return log.call(this, category, event, data, options);
    };
    let requests = 0, tools = 0, error = '';
    const brain: LLMProvider = {
      name: 'openai-codex', defaultModel: 'synthetic', available: () => true,
      async *chat() {},
      async *streamChat() {
        requests++;
        if (requests === 1) {
          yield { type: 'tool_call', id: 'first', name: 'Read', args: { path: 'scene.txt' } };
          yield { type: 'finish', reason: 'tool_calls' };
        } else { yield { type: 'text', delta: 'done' }; yield { type: 'finish', reason: 'stop' }; }
      },
    };
    try {
      await streamLLMWithTools([{ role: 'user', content: 'Read the scene.' }], {
        onText() {}, dispatchTool: async () => { tools++; return 'scene'; },
      }, { initialProvider: brain, tools: [{ name: 'Read', description: 'read', parameters: { type: 'object' } }], seatLoop: false });
    } catch (e) { error = String((e as Error).message); }
    finally {
      debug.log = log; globalThis.fetch = network; setUserConfigOverlay(previous);
      if (beforeSim === undefined) delete process.env.ELANOUS_SIM_UNIVERSE; else process.env.ELANOUS_SIM_UNIVERSE = beforeSim;
      if (beforeRun === undefined) delete process.env.ELANOUS_UX_SIM_RUN_ID; else process.env.ELANOUS_UX_SIM_RUN_ID = beforeRun;
      if (beforeAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = beforeAnthropic;
    }
    return { requests, tools, error, warnings };
  }, cacheName, id, `sl_turn_${id}`);
}

async function endedChosenAndSpare(root: string) {
  return withZaiLease(root, Date.now() - 60_000, async () => {
    const log = debug.log; let warnings = 0;
    debug.log = function (category, event, data, options) {
      if (category === 'llm' && event === 'standby-key-expired') warnings++;
      return log.call(this, category, event, data, options);
    };
    try {
      const spares = [0, 1].map(() => said(() => _explainAndLogFallbackCandidatesForTest(['openai-codex'], ['openrouter'])));
      const chosen = await turn({ llm: { provider: 'openrouter', model: OPENROUTER_MODEL } } as never);
      return { spares, warnings, chosen };
    } finally { debug.log = log; }
  }, 'openrouter_api_key', 'openrouter', 'sl_chosen_and_spare');
}

const CASES: Record<string, { title: string; run(root: string): Promise<unknown> | unknown; ok(r: never): boolean }> = {
  'RELAY-SPARE-KEY-EXPIRED': { title: 'A relayed turn goes on although the lease of a spare brain has ended',
    run: root => withZaiLease(root, Date.now() - 60_000, () => said(() => _explainAndLogFallbackCandidatesForTest(['hq-relay'], ['zai', 'openrouter']))),
    ok: (r: string) => r.startsWith('went on') && !r.includes('glm') && !r.includes('openrouter') },
  'PAID-SPARE-KEY-EXPIRED': { title: 'A turn on a subscription goes on although the key lease of the paid spare brain has ended',
    run: async root => ({ old: await withZaiLease(root, Date.now() - 60_000, () => said(() => _explainAndLogFallbackCandidatesForTest(['openai-codex'], ['openrouter'])), 'openrouter_api_key', 'openrouter'),
      openrouter: await paidSpareTurn(join(root, 'openrouter'), 'openrouter_api_key', 'openrouter'),
      zai: await paidSpareTurn(join(root, 'zai'), 'zai_api_key', 'zai'),
      anthropic: await paidSpareTurn(join(root, 'anthropic'), 'anthropic_api_key', 'anthropic'),
      ended: await endedChosenAndSpare(join(root, 'ended')) }),
    ok: (r: { old: string; openrouter: { tools: number; error: string; warnings: string[] }; zai: { tools: number; error: string; warnings: string[] }; anthropic: { tools: number; error: string; warnings: string[] }; ended: { spares: string[]; warnings: number; chosen: string } }) => r.old.startsWith('went on') && !r.old.includes('openrouter')
      && r.openrouter.tools === 1 && !r.openrouter.error && r.openrouter.warnings.includes('llm')
      && r.zai.tools === 1 && !r.zai.error && r.zai.warnings.includes('zai.coding-plan')
      && r.anthropic.tools === 1 && !r.anthropic.error && r.anthropic.warnings.includes('llm')
      && r.ended.spares.every(s => s.startsWith('went on') && !s.includes('openrouter')) && r.ended.warnings === 1
      && r.ended.chosen.startsWith('stopped at make · 0 calls · 자격 없음 · 정적 키 임대 만료') },
  'PROVIDER-LIST-KEY-EXPIRED': { title: 'The list of providers shows a provider whose key lease has ended as not available, and still shows the others',
    run: root => withZaiLease(root, Date.now() - 60_000, () => said(() => listProviders().filter(p => ['openrouter', 'openai-codex'].includes(p.name)).map(p => p.name === 'openrouter' ? [p.name, p.available] : p.name).sort()), 'openrouter_api_key', 'openrouter'),
    ok: (r: string) => r === 'went on: [["openrouter",false],"openai-codex"]' || r === 'went on: ["openai-codex",["openrouter",false]]' },
  'RELAY-BODY-STARTS-KEY-EXPIRED': { title: 'A body on a relayed brain starts although the key lease of its host\'s configured provider has ended, and a turn on that provider still stops',
    run: root => withZaiLease(root, Date.now() - 60_000, async () => {
      const on = (model: string) => ({ llm: { provider: 'openrouter', model } }) as never;
      return [said(() => decideProviderForConfig(on('hq:claude')).auth), said(() => getProviderForConfig(on('hq:claude')).name), await turn(on(OPENROUTER_MODEL))];
    }, 'openrouter_api_key', 'openrouter'),
    ok: (r: string[]) => r[0] === 'went on: "none"' && r[1] === 'went on: "acp:hq"' && r[2]!.startsWith('stopped at make · 0 calls · 자격 없음 · 정적 키 임대 만료') },
  'RELAY-BODY-STARTS-GLM-KEY-EXPIRED': { title: 'The same with GLM as the configured provider: the relayed body starts and its first line is written, and a turn on GLM still stops',
    run: root => withZaiLease(root, Date.now() - 60_000, async () => {
      const on = (model: string) => ({ llm: { provider: 'glm', model } }) as never;
      return [said(() => decideProviderForConfig(on('hq:agy')).auth), said(() => inspectActiveProvider(on('hq:agy')).auth), said(() => getProviderForConfig(on('hq:agy')).name), await turn(on(ZAI_CODING_DEFAULT_MODEL))];
    }),
    ok: (r: string[]) => r[0] === 'went on: "none"' && r[1] === 'went on: "none"' && r[2] === 'went on: "acp:hq"' && r[3]!.startsWith('stopped at make · 0 calls · 자격 없음 · 정적 키 임대 만료') },
  'PAID-TURN-KEY-EXPIRED': { title: 'The list of spares is still made for a turn that began on a paid brain whose key lease has ended',
    run: root => withZaiLease(root, Date.now() - 60_000, () => said(() => _explainAndLogFallbackCandidatesForTest(['openrouter'], ['openrouter', 'grok'])), 'openrouter_api_key', 'openrouter'),
    ok: (r: string) => r.startsWith('went on') && !r.includes('"openrouter"') },
  'OPEN-CIRCUIT-KEY-EXPIRED': { title: 'A turn whose brain has an open circuit passes over a spare whose lease has ended, also one that ends after it was picked',
    run: root => withZaiLease(root, Date.now() + 3_600_000, () => {
      const end = (n: number) => { let asked = 0; return () => { if (asked++ < n) return true; throw new StaticLeaseExpiredError('expired', 'synthetic', 'sl_sim', new Date(0).toISOString()); }; };
      const brains: Record<string, () => boolean> = { active: () => true, ended: end(0), endsAfterPick: end(1), last: () => true };
      const go = (chain: string[]) => said(() => openCircuitAlternative('active', chain, names => names.find(n => n !== 'active') ?? names[0], n => ({ name: n, available: brains[n]! }) as never)?.name ?? 'none');
      return [go(['ended', 'endsAfterPick', 'last']), go(['ended'])];
    }), ok: (r: string[]) => r[0] === 'went on: "last"' && r[1] === 'went on: "none"' },
  'RELAY-SPARE-KEY-ALIVE': { title: 'A lease that is alive still leaves the spare brain on the list',
    run: root => withZaiLease(root, Date.now() + 3_600_000, () => said(() => zaiStandsBy())), ok: (r: string) => r === 'went on: true' },
  'RELAY-SPARE-KEY-IN-USE': { title: 'The same ended lease still stops the turn that runs on it',
    run: root => withZaiLease(root, Date.now() - 60_000, async () => {
      let asked = 0;
      const glm = makeZaiCodingPlanProvider({ provider: 'glm', model: 'synthetic' } as never, { makeCompat: () => { asked++; return {} as never; }, openRouterKey: () => undefined, quotaSnapshot: () => null } as never);
      try { for await (const _ of glm.streamChat!([{ role: 'user', content: 'go' }], {} as never)) { /* nothing is expected */ } return { asked, end: 'answered' }; } catch (e) { return { asked, end: String((e as Error).message).slice(0, 60) }; }
    }), ok: (r: { asked: number; end: string }) => r.asked === 0 && r.end.startsWith('자격 없음 · 정적 키 임대 만료') },
  'SCENE-REAL-KEY-IN-REACH': { title: 'A scene that can read a key of its machine fails, without saying the key',
    run: root => withZaiLease(root, Date.now() + 3_600_000, () => {
      process.env.ELANOUS_KEEP_ENV_KEYS = '1'; process.env.ZAI_API_KEY = 'planted-by-this-scene'; _resetKeyCacheForTests();
      return said(onlySyntheticKey);
    }), ok: (r: string) => r.startsWith('stopped: a key that is not the synthetic one') && !r.includes('planted') },
  'RELAY-SPARE-NEEDED': { title: 'When the relay fails and the spare cannot start, the failure names both',
    async run() {
      const relay = makeHqRelayProvider('agy', { url: () => 'http://127.0.0.1:9', token: () => 'synthetic', capsuleBase: () => 'sim', restartWaitMs: 0, fetch: (async () => { throw new Error('connection refused'); }) as unknown as typeof fetch,
        fallback: async () => { throw new Error('정적 키 임대 만료 · zai_api_key'); }, log: () => {} } as never);
      try { for await (const _ of relay.streamChat!([{ role: 'user', content: 'go' }], {} as never)) { /* nothing is expected */ } return 'answered'; } catch (e) { return (e as Error).message; }
    }, ok: (r: string) => r.includes('unreachable') && r.includes('zai_api_key') },
  'CHILD-BRAIN-NEVER-STARTED': { title: 'No tool call and no end of its own is a brain that never started, and its own words come first',
    run: () => ({ dead: report(SAID, 0), silent: report('nothing at all', 0), worked: report('I read the code. Nothing to change.', 12), already: report('Already on main.', 0, true),
      boot: report(SAID, 0, false, 'the prompt was not taken'), oldError: report('I read the code.\n❌ an old failure a tool printed\nNothing to change.', 5, true) }),
    ok: (r: Record<string, { reason?: string; first?: string }>) => r.dead!.reason === 'brain-call-failed' && !!r.dead!.first?.startsWith('❌ 자격 없음') && r.silent!.reason === 'brain-call-failed'
      && r.worked!.reason === 'no-diff' && r.already!.reason === 'no-diff'
      && !!r.boot!.first?.startsWith('❌ 자격 없음') && r.oldError!.reason === 'no-diff' && r.oldError!.first === 'I read the code.' },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([id, c]) => ({ id, title: c.title,
  async run(ctx) {
    const r = await c.run(join(ctx.universeRoot, id)); ctx.recorder.event('spare-key', { r } as never);
    return c.ok(r as never) ? { ok: true as const } : { ok: false as const, reason: 'a spare key stopped the turn, or its end was filed under another cause', diff: `expected: healthy turns reach one tool call; ended chosen stops, ended spare omitted with one warning; observed: ${JSON.stringify(r)}` };
  },
}));

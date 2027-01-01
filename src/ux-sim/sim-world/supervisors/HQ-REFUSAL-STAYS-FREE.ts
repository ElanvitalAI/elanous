// 12-30: since the server no longer waits for ssh, an unconfirmed headquarters refuses its Codex login. That refusal must be the end of it: no paid brain may take the
// turn, no account is tried or marked, and the login that still has a day to live is not used. The real loader in a real child program without the test runner's mark,
// the real relay door and body, the real voice of a loop. Stand-ins: a program named ssh, a made-up login, made-up brains.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { makeHqRelayProvider, _resetRelayClientForTest } from '../../../llm/brain-relay/client.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { makeBrainRelayHandler } from '../../../llm/brain-relay/server.js';
import type { LLMProvider } from '../../../llm/types.js';
import { resetExhaustedVoiceProviders, roleLlm } from '../../../loop-agent/role-llm.js';
import { CodexHeadquartersUnconfirmedError } from '../../../oauth/codex.js';
import { preflightNextTuiAuth } from '../../../tui-client/next-auth-preflight.js';
import type { UserConfig } from '../../../user-config/schema.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..'), HOUR = 3600;
const scene = async (reason: string, run: () => Promise<void>) => {
  try { await run(); return { ok: true as const }; } catch (e) { return { ok: false as const, reason, diff: e instanceof Error ? e.message : String(e) }; }
};
const refusal = () => new CodexHeadquartersUnconfirmedError('no-quorum-expired');
const brain = (name: string, asked: string[], answer: () => string): LLMProvider => ({ name, defaultModel: 'm', available: () => true, async *chat() { asked.push(name); yield answer(); },
  async *streamChat() { asked.push(name); yield { type: 'text', delta: answer() }; yield { type: 'finish', reason: 'stop' }; } });

/** Loads the login the way a request does, in a program of its own. */
async function load(root: string, ssh: string, confirmedAgo: number): Promise<{ out: { login: string | null; error: string | null; code: string | null; tokenCalls: number; runner: boolean }; asked: string }> {
  const home = join(root, 'home'), state = join(home, '.elanous'), bin = join(root, 'bin'), now = Math.floor(Date.now() / 1000), me = hostname();
  for (const d of [join(state, 'hq'), bin]) mkdirSync(d, { recursive: true });
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash\necho "$*" >> "${root}/asked"\n${ssh}\n`, { mode: 0o755 });
  const config = JSON.stringify({ hq: { arbiter: 'arbiter-1', standby: 'standby-1', hostName: me }, llm: { codexTokenOwnerHost: me, provider: 'openai-codex' } });
  writeFileSync(join(state, 'config.json'), config); writeFileSync(join(state, 'user-config.json'), config);
  writeFileSync(join(state, 'hq', 'local.json'), JSON.stringify({ holder: me, generation: 7, confirmedAt: now - confirmedAgo, ttlSeconds: 1500 }));
  writeFileSync(join(state, 'auth.json'), JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', lastRefresh: new Date().toISOString(), chatGPT: { accountId: 'made-up' }, accountUuid: 'made-up',
    tokens: { accessToken: 'made-up-login', refreshToken: 'made-up', expiresAt: (now + 24 * HOUR) * 1000 } } } }), { mode: 0o600 });
  writeFileSync(join(root, 'load.ts'), `import { loadFreshCodexAuthState } from ${JSON.stringify(join(REPO, 'src/oauth/codex.ts'))};
import { isUnderTestRunner } from ${JSON.stringify(join(REPO, 'src/oauth/store.ts'))};
let tokenCalls = 0, login: string | null = null, error: string | null = null, code: string | null = null;
const fetchImpl = (async () => { tokenCalls++; return new Response('{}', { status: 500 }); }) as unknown as typeof fetch;
globalThis.fetch = fetchImpl;
try { login = (await loadFreshCodexAuthState({ fetchImpl }))?.tokens.accessToken ?? null; } catch (e) { error = (e as Error).message; code = String((e as { code?: unknown }).code ?? ''); }
console.log('SAID ' + JSON.stringify({ login, error, code, tokenCalls, runner: isUnderTestRunner() })); process.exit(0);
`);
  const child = spawn(process.execPath, [join(root, 'load.ts')], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], env: { NODE_ENV: 'production', PATH: `${bin}:/usr/bin:/bin`, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', TMPDIR: root } });
  let text = ''; child.stdout.setEncoding('utf8').on('data', (d: string) => { text += d; }); child.stderr.setEncoding('utf8').on('data', (d: string) => { text += d; });
  await new Promise(done => child.on('close', done));
  const line = /^SAID (.*)$/mu.exec(text)?.[1]; assert.ok(line, `the program said nothing: ${text.slice(-600)}`);
  return { out: JSON.parse(line), asked: existsSync(join(root, 'asked')) ? readFileSync(join(root, 'asked'), 'utf8') : '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'UNCONFIRMED-HQ-LEAVES-A-LIVE-LOGIN', title: 'A login with a day to live is not used while the arbiter is silent, and nobody asks for a new token', run: ({ universeRoot, recorder }) => scene('an unconfirmed headquarters used its login', async () => {
    const silent = await load(join(universeRoot, 'silent'), 'exec sleep 60', 2 * HOUR);
    assert.equal(silent.out.runner, false, 'the program must not carry the mark of the test runner'); assert.match(silent.asked, /arbiter-1/u);
    assert.deepEqual([silent.out.login, silent.out.code, silent.out.tokenCalls], [null, 'headquarters-unconfirmed', 0], JSON.stringify(silent.out));
    const now = Math.floor(Date.now() / 1000), lease = JSON.stringify({ holder: hostname(), generation: 7, acquiredAt: now, renewedAt: now, ttlSeconds: 1500, views: {}, dualUnreachableStreak: 0 });
    const heard = await load(join(universeRoot, 'heard'), `echo ${now}; echo ----; echo '${lease}'`, 2 * HOUR);
    assert.deepEqual([heard.out.login, heard.out.error, heard.out.tokenCalls], ['made-up-login', null, 0], 'the same computer, confirmed: the login is used');
    recorder.event('hq.refusal.login', { tokenCalls: silent.out.tokenCalls });
  }) },
  { id: 'HQ-REFUSAL-NEVER-STARTS-A-PAID-BRAIN', title: 'Relay bodies and loop voices go to another subscription after the refusal, never to a paid brain', run: ({ recorder }) => scene('the refusal led to a paid brain', async () => {
    const policy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['terra'], perCapsuleMax: 1, backends: { terra: { id: 'terra', route: 'terra', payer: 'terra', maxSessions: 1, enabled: true, billing: 'subscription' } } }; // source: made-up capacity of the scene
    const body = async (spare: string, answer: () => string, upstream: () => string) => {
      _resetRelayClientForTest(); const asked: string[] = [], said: string[] = [];
      const door = makeBrainRelayHandler({ policy: () => policy, admission: new RelayAdmission(policy), token: () => 'key', tailnetPeer: () => 'peer', refOf: id => ({ ref: id, provider: 'openai-codex' }),
        provider: () => brain('openai-codex', asked, upstream), endSession: () => 0, record: () => {} });
      const relay = makeHqRelayProvider('terra', { url: () => 'http://relay.test', token: () => 'key', capsuleBase: () => 'body', mayPay: () => true, log: () => {},
        fallback: async () => ({ provider: brain(spare, asked, answer), model: 'm' }), fetch: ((url: string | URL, init?: RequestInit) => door.handle(new Request(url, init))) as unknown as typeof fetch });
      try { for await (const e of relay.streamChat!([{ role: 'user', content: 'go' }], { sessionId: spare })) if (e.type === 'text') said.push(e.delta); return { asked, said: said.join(''), error: null }; }
      catch (e) { return { asked, said: said.join(''), error: e as Error & { code?: string } }; }
    };
    const no = () => { throw refusal(); }, yes = () => 'answer';
    const paid = await body('openrouter', yes, no); assert.deepEqual([paid.asked, paid.said, paid.error?.code], [['openai-codex'], '', 'headquarters-unconfirmed']); assert.match(paid.error!.message, /could not confirm that it is headquarters/u);
    assert.deepEqual(await body('grok', yes, no), { asked: ['openai-codex', 'grok'], said: 'answer', error: null }, 'another subscription may answer');
    const used = await body('grok', () => { throw new Error('usage limit reached'); }, no); assert.equal(used.error?.code, 'headquarters-unconfirmed', 'its used-up plan must not open the paid road either');
    assert.deepEqual((await body('openrouter', yes, () => { throw new Error('the line broke'); })).asked.at(-1), 'openrouter', 'every other failure goes on as before');

    const voice = async (steps: readonly string[], fails: Record<string, () => never>) => {
      resetExhaustedVoiceProviders(); const asked: string[] = [];
      const llm = roleLlm('coordinator', { site: 'loop-agent:scene' }, { resolve: () => ({ provider: steps[0]!, model: 'm' }), provider: (name, model) => ({ name, model }), fallbacks: () => steps.slice(1).map(provider => ({ provider, model: 'm' })),
        stream: async (_m, o) => { const name = (o.provider as unknown as { name: string }).name; asked.push(name); fails[name]?.(); return 'answer'; } })!;
      const turn = () => llm.complete('s', 'u').then(r => r.model, (e: Error) => e.message);
      return { asked, first: await turn(), second: await turn() };
    };
    const only = await voice(['openai-codex', 'openrouter'], { 'openai-codex': no }); assert.deepEqual(only.asked, ['openai-codex', 'openai-codex'], 'the next turn does not begin on the paid step either'); assert.match(only.second, /headquarters/u);
    const full = await voice(['openai-codex', 'grok', 'openrouter'], { 'openai-codex': no, grok: () => { throw new Error('limit'); } }); assert.ok(!full.asked.includes('openrouter'), full.asked.join());
    assert.equal((await voice(['openai-codex', 'openrouter', 'grok'], { 'openai-codex': no })).first, 'grok/m'); assert.equal((await voice(['openai-codex', 'openrouter'], { 'openai-codex': () => { throw new Error('limit'); } })).first, 'openrouter/m');
    resetExhaustedVoiceProviders(); recorder.event('hq.refusal.paid', { paid: 0 });
  }) },
  { id: 'HQ-REFUSAL-IS-SHOWN-AS-IT-IS', title: 'The terminal shows that sentence; no account is tried, marked or called expired', run: ({ recorder }) => scene('the terminal hid the refusal or blamed an account', async () => {
    let recovered = 0; const config = { llm: { provider: 'openai-codex' } } as UserConfig;
    const shown = (recover: () => Promise<never>, first: Error) => preflightNextTuiAuth(config, { load: async () => { throw first; }, request: () => { recovered++; return false; }, owner: { recover } }).then(() => null, (e: Error) => e.message);
    const said = refusal(); assert.equal(await shown(async () => { recovered++; throw new Error('x'); }, said), said.message); assert.equal(recovered, 0);
    assert.equal(await shown(async () => { throw said; }, new Error('lease expired')), said.message, 'refused in the middle of a recovery');
    recorder.event('hq.refusal.shown', { recovered });
  }) },
];

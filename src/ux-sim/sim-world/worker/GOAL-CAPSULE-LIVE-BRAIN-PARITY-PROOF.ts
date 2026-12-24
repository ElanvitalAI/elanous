import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadMix } from '../../../kit/resource-facts/llm-mix.js';
import { resolveBrain } from '../../../kit/brain-supply/live.js';
import { accountPinFor, capsuleLaunchEnv, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { brainFor, loadBrainDoorPolicy, type BrainAsk, type BrainCandidate } from '../../../kit/brain-door/index.js';
import { capsuleReady, capsuleRouteProbe } from '../../../kit/brain-door/capsule-ready.js';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import type { SimWorldScenario } from '../types.js';

const core = 'GOAL-CAPSULE-LIVE-BRAIN-PARITY-PROOF';
const check = (ok: unknown, why: string) => { if (!ok) throw Error(why); };
function routes() {
  const mix = loadMix().policy!;
  return [...new Set(Object.values(mix.mix).flatMap(row => Object.values(row).flatMap(w => Object.keys(w ?? {}))))]
    .flatMap(name => { const brain = resolveBrain(name); return brain ? [{ ...brain, payer: mix.payers[name] ?? name }] : []; });
}

async function boot(pin: Record<string, string>, credential = true, fake = false) {
  const home = mkdtempSync(join(tmpdir(), 'capsule-parity-'));
  const root = join(home, '.elanous-test');
  mkdirSync(root);
  mkdirSync(join(home, '.cache'));
  if (credential) {
    writeFileSync(join(home, '.cache', 'zai_api_key'), 'synthetic-key');
    const mirror = join(home, '.elanous', 'remote-parent-credentials/cli-mirror/auth.json');
    mkdirSync(dirname(mirror), { recursive: true });
    writeFileSync(mirror, JSON.stringify({ version: 1, providers: {
      'openai-codex:team': { authMode: 'chatgpt', accountUuid: 'synthetic-account', codexHome: join(home, 'synthetic-codex'), tokens: { accessToken: 'synthetic-access', refreshToken: '', refresh_token: '',
        expiresAt: Date.now() + 86_400_000 } }, // Fixture lease: one day, beyond refresh window.
    } }));
  }
  try {
    const child = Bun.spawn([process.execPath, import.meta.path, '--boot', '--config-dir', root], {
      env: { PATH: process.env.PATH, HOME: home, NODE_ENV: 'production',
        ELANOUS_KEY_CACHE_DIR: join(home, '.cache'),
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_STATE_DIR: root,
        ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_CODEX_ACCOUNT: 'team', ...pin, ...(fake ? { ELANOUS_LLM_MODE: 'fake' } : {}) },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error(`Boot exited ${code}: ${err.slice(-700)}`);
    const row = out.trim().split('\n').reverse().find(line => line.startsWith('{"mode"') || line.startsWith('{"class"'));
    if (!row) throw Error(`No boot receipt: ${code} ${err.slice(-700)}`);
    return JSON.parse(row);
  } finally { rmSync(home, { recursive: true, force: true }); }
}

async function scene(id: string) {
  const policy = loadFleetConductorPolicy();
  const available = routes();
  const keyed = available.find(b => b.provider === 'glm')!;
  check(keyed, 'Mix must provide the observed key-backed route');
  if (id.endsWith('-LOGIN-LOSS')) {
    // The brain door asks the worker about each route in its order; a worker that lost the first login gets the next one.
    const attempts: string[] = [];
    const probeErrors: string[] = [];
    const candidate = (route: string, provider: string): BrainCandidate => ({ id: route, provider, accounts: [], billing: 'subscription', model: resolveBrain(route)!.model, signin: null });
    const chain = [candidate(available.find(b => b.provider === 'grok')!.name, 'grok'), candidate(keyed.name, 'glm')];
    const facts = { book: new Map(), usage: [], caps: {}, defaultCapPct: 100, pace: {} };
    const door = { policy: () => loadBrainDoorPolicy(), candidatesFor: () => chain, signin: () => {},
      ask: (a: Omit<BrainAsk, 'nowMs'>) => brainFor({ ...a, nowMs: Date.now() }, facts, loadBrainDoorPolicy().policy!) } as unknown as Parameters<typeof missionBrainFor>[0];
    const probeHome = mkdtempSync(join(tmpdir(), 'capsule-probe-'));
    mkdirSync(join(probeHome, '.elanous'));
    mkdirSync(join(probeHome, '.cache'));
    writeFileSync(join(probeHome, '.cache', 'zai_api_key'), 'synthetic-key');
    mkdirSync(join(probeHome, 'bin'));
    const binEntry = resolve(import.meta.dir, '../../../../bin/elanous.mjs');
    writeFileSync(join(probeHome, 'bin', 'eln'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(binEntry)} "$@"\n`, { mode: 0o755 });
    const worker = (script: string) => {
      const model = /ELANOUS_LLM_MODEL='([^']+)'/.exec(script)![1]!;
      attempts.push(model);
      check(script.includes('eln brain probe --capsule'), 'Selection must invoke worker capability entry');
      const res = Bun.spawnSync(['sh', '-e', '-c', script], {
        env: { PATH: `${join(probeHome, 'bin')}:${process.env.PATH}`, HOME: probeHome, NODE_ENV: 'production',
          ELANOUS_KEY_CACHE_DIR: join(probeHome, '.cache'), ELANOUS_LLM_MODE: 'real' },
        stdout: 'pipe', stderr: 'pipe',
      });
      probeErrors.push(`exit ${res.exitCode}: out=${res.stdout.toString().slice(-700)} err=${res.stderr.toString().slice(-700)}`);
      return res.exitCode === 0 ? res.stdout.toString() : null;
    };
    try {
      const brain = missionBrainFor(door, { backends: [], hqHost: 'hq', probe: () => 'not asked', relay: () => ({ why: 'none' }),
        ready: (host, c) => capsuleReady({ host, route: c.id, path: '' }, worker) }, { host: 'hand-a', native: true, relay: false, capsule: true });
      const pin = accountPinFor(false, policy.placement.account, () => ({ verdict: 'refused', provider: null, account: null, model: null, why: 'sim' }), undefined, brain);
      check(capsuleRouteProbe({}, true, '', () => '{"ready":true}') === false, 'A missing mission login marker must refuse an account pin');
      check(capsuleRouteProbe({}, false, '', () => '{"ready":false}') === false, 'A failed worker probe must refuse the route');
      check(capsuleRouteProbe({}, false, '', () => null) === null, 'No answer is no readiness');
      check(attempts.length === 2 && pin.env?.ELANOUS_LLM_MODEL === keyed.model, `Unavailable first route must fall to next fit: ${JSON.stringify({ attempts, pin, probeErrors, expected: keyed.model })}`);
      check((await boot(capsuleLaunchEnv(policy, pin, false))).mode === 'real', 'Fallback must boot live');
    } finally { rmSync(probeHome, { recursive: true, force: true }); }
    return;
  }
  const env = capsuleLaunchEnv(policy, { account: null, why: 'synthetic brain receipt',
    env: { ELANOUS_LLM_PROVIDER: keyed.provider!, ELANOUS_LLM_MODEL: keyed.model } }, false);
  if (id.endsWith('-NO-CREDENTIAL')) {
    check((await boot(env, false)).class === 'brain', 'Missing worker credential must refuse before execution');
    check((await boot(env, true, true)).class === 'brain', 'Explicit fake must refuse production launch');
    return;
  }
  check((await boot(env)).mode === 'real', 'Policy-selected API route must boot live');
  const codex = available.find(b => b.provider === policy.placement.account.provider)!;
  check((await boot({ ...env, ELANOUS_LLM_PROVIDER: codex.provider!, ELANOUS_LLM_MODEL: codex.model,
    ELANOUS_LLM_MODE: 'real', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1' })).mode === 'real', 'Codex mirror route must boot live');
  check((await boot({ ...env, ELANOUS_LLM_PROVIDER: codex.provider!, ELANOUS_LLM_MODEL: codex.model,
    ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1' }, false)).class === 'brain', 'Access-only flag without a mirror must refuse');
  const relay = { ...env, ELANOUS_LLM_PROVIDER: available.find(b => b.provider === 'grok')!.provider!, ELANOUS_LLM_MODEL: 'hq:fixture',
    ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid:1' };
  const result = await boot(relay, false);
  check(result.mode === 'real' && result.url === relay.ELANOUS_BRAIN_RELAY_URL, 'Relay URL must survive config-dir boot');
  delete (relay as Record<string, string>).ELANOUS_BRAIN_RELAY_URL;
  check((await boot(relay, false)).class === 'brain', 'Lost relay pin must refuse production launch');
}

if (import.meta.main && process.argv.includes('--boot')) {
  try {
    applyCliUniverseFlags();
    console.log(JSON.stringify({ mode: process.env.ELANOUS_LLM_MODE ?? 'real', url: process.env.ELANOUS_BRAIN_RELAY_URL }));
  } catch (error) { console.log(JSON.stringify({ class: (error as { class?: string }).class, error: String(error) })); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [core, `${core}-LOGIN-LOSS`, `${core}-NO-CREDENTIAL`].map(id => ({
  id, title: id === core ? 'Mix route and relay boot remain live' : id.endsWith('LOGIN-LOSS')
    ? 'Worker login loss selects the next fit route' : 'Missing credentials and fake mode refuse production execution',
  async run() { try { await scene(id); return { ok: true }; } catch (e) { return { ok: false, diff: String(e) }; } },
}));

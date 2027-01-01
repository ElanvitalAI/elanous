import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadMix } from '../../../kit/resource-facts/llm-mix.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { issueBrainReceipt, loadSupplyContract } from '../../../kit/brain-supply/index.js';
import { accountPinFor, capsuleLaunchEnv, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { brainFor, loadBrainDoorPolicy, type BrainAsk, type BrainCandidate } from '../../../kit/brain-door/index.js';
import { capsuleReady, capsuleRouteProbe } from '../../../kit/brain-door/capsule-ready.js';
import { applyCliUniverseFlags } from '../../../cli/universe-flags.js';
import { resolveDefaultProvider } from '../../../llm.js';
import { GROK_SUBSCRIPTION_BASE_URL } from '../../../grok/credential.js';
import { ZAI_CODING_PLAN_URL } from '../../../llm/zai-coding-plan.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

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
        LLM_ACCOUNT_POLICY_PACK: join(home, 'absent-policy.yaml'), RESOURCE_FACTS_LEDGER: join(home, 'ledger.jsonl'),
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness', ELANOUS_STATE_DIR: root,
        ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: join(home, 'synthetic-codex'), ...pin, ...(fake ? { ELANOUS_LLM_MODE: 'fake' } : {}) },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error(`Boot exited ${code}: ${err.slice(-700)}`);
    const row = out.trim().split('\n').reverse().find(line => line.startsWith('{"mode"') || line.startsWith('{"class"'));
    if (!row) throw Error(`No boot receipt: ${code} ${err.slice(-700)}`);
    return JSON.parse(row);
  } finally { rmSync(home, { recursive: true, force: true }); }
}

function writeSyntheticCredentials(home: string): void {
  mkdirSync(join(home, '.cache'), { recursive: true });
  writeFileSync(join(home, '.cache', 'zai_api_key'), 'synthetic-key');
  const mirror = join(home, '.elanous', 'remote-parent-credentials/cli-mirror/auth.json');
  mkdirSync(dirname(mirror), { recursive: true });
  writeFileSync(mirror, JSON.stringify({ version: 1, providers: {
    'openai-codex:team': { authMode: 'chatgpt', accountUuid: 'synthetic-account', codexHome: join(home, 'synthetic-codex'), tokens: { accessToken: 'synthetic-access', refreshToken: '', refresh_token: '',
      expiresAt: Date.now() + 86_400_000 } }, // Fixture lease: one day, beyond refresh window.
  } }));
}

async function launchAndBootLive(
  baseDir: string,
  pin: Record<string, string>,
  opts: { credential?: boolean; fake?: boolean; liveReply?: boolean; grokSignin?: boolean } = {},
): Promise<{ mode?: string; url?: string; providerName?: string; available?: boolean; reply?: string; class?: string; error?: string; dispatchError?: string }> {
  mkdirSync(baseDir, { recursive: true });
  const home = mkdtempSync(join(baseDir, 'capsule-live-'));
  const root = join(home, '.elanous-test');
  const cacheDir = join(home, '.cache');
  const repo = join(home, 'repo');
  mkdirSync(root, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(repo, { recursive: true });
  if (opts.credential !== false) writeSyntheticCredentials(home);
  if (opts.grokSignin) {
    mkdirSync(join(home, '.grok'), { recursive: true });
    writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({ 'https://auth.x.ai::synthetic': {
      key: 'synthetic-grok-token', expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    } }));
  }
  const gitEnv = { ...process.env, HOME: home };
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { env: gitEnv });
  execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'base'], { env: gitEnv });
  try {
    const child = Bun.spawn([process.execPath, import.meta.path, '--launch-and-boot'], {
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        NODE_ENV: 'production',
        ELANOUS_KEY_CACHE_DIR: cacheDir,
        LLM_ACCOUNT_POLICY_PACK: join(home, 'absent-policy.yaml'),
        RESOURCE_FACTS_LEDGER: join(home, 'ledger.jsonl'),
        ELANOUS_STATE_DIR: root,
        ELANOUS_STATE_DIR_SOURCE: 'derived',
        ELANOUS_CODEX_ACCOUNT: 'team',
        ELANOUS_CODEX_ACCOUNT_HOME: join(home, 'synthetic-codex'),
        ELANOUS_PARITY_HOME: home,
        ELANOUS_PARITY_PIN: JSON.stringify(pin),
        ELANOUS_PARITY_LIVE: opts.liveReply ? '1' : '0',
        ...(pin.ELANOUS_CAPSULE_PROD_DISPATCH ? { ELANOUS_CAPSULE_PROD_DISPATCH: pin.ELANOUS_CAPSULE_PROD_DISPATCH } : {}),
        ...(opts.fake ? { ELANOUS_LLM_MODE: 'fake' } : {}),
      },
      stdout: 'pipe', stderr: 'pipe',
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error(`Shipped launch-and-boot exited ${code}: ${err.slice(-700)}`);
    const row = out.trim().split('\n').reverse().find(line => line.startsWith('{"mode"') || line.startsWith('{"class"'));
    if (!row) throw Error(`No shipped launch-and-boot receipt: ${code} ${err.slice(-700)}`);
    return JSON.parse(row);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

async function runShippedLaunchAndBoot(home: string, pin: Record<string, string>, liveReply: boolean) {
  const root = join(home, '.elanous-test');
  const cacheDir = join(home, '.cache');
  const repo = join(home, 'repo');
  const cleanParentEnv: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: home,
    NODE_ENV: 'production',
    ELANOUS_KEY_CACHE_DIR: cacheDir,
    LLM_ACCOUNT_POLICY_PACK: join(home, 'absent-policy.yaml'),
    RESOURCE_FACTS_LEDGER: join(home, 'ledger.jsonl'),
    ELANOUS_STATE_DIR: root,
    ELANOUS_STATE_DIR_SOURCE: 'derived',
    ELANOUS_CODEX_ACCOUNT: 'team',
    ELANOUS_CODEX_ACCOUNT_HOME: join(home, 'synthetic-codex'),
    ...(pin.ELANOUS_CAPSULE_PROD_DISPATCH ? { ELANOUS_CAPSULE_PROD_DISPATCH: pin.ELANOUS_CAPSULE_PROD_DISPATCH } : {}),
    ...(process.env.ELANOUS_LLM_MODE ? { ELANOUS_LLM_MODE: process.env.ELANOUS_LLM_MODE } : {}),
  };
  const runtimeRoot = resolve(import.meta.dir, '../../../..');
  const workdir = resolveElanWorkdirContract({
    run: 'capsule-live-brain-parity',
    universe: 'prod',
    prodRoot: root,
    stateRoot: root,
    configDir: root,
    stateDirSource: 'derived',
    runtimeRoot,
    installed: false,
    execPath: process.execPath,
    installedEln: null,
    repo,
    worktreeRoot: '.elanous-worktrees',
    salvageRoot: '.elanous-salvage',
    parentEnv: cleanParentEnv,
    provenance: { universe: 'sim', eln: 'sim' },
  }, loadElanWorkdirPolicy());
  let bootReceipt: { mode?: string; url?: string; providerName?: string; available?: boolean; reply?: string; class?: string; error?: string } | null = null;
  let stderrTail = '';
  let resolveClosed!: () => void;
  const childClosed = new Promise<void>(r => { resolveClosed = r; });
  const host: ChildHarnessHost = {
    ...realChildHarnessHost,
    prExists: () => true,
    start: (_argv, cwd, childEnv) => {
      const child = spawn(process.execPath, [import.meta.path, '--boot', '--config-dir', root, ...(liveReply ? ['--live-reply'] : [])], {
        cwd,
        env: {
          ...childEnv,
          HOME: home,
          NODE_ENV: 'production',
          ELANOUS_KEY_CACHE_DIR: cacheDir,
          LLM_ACCOUNT_POLICY_PACK: join(home, 'absent-policy.yaml'),
          RESOURCE_FACTS_LEDGER: join(home, 'ledger.jsonl'),
          ELANOUS_CODEX_ACCOUNT: 'team',
          ELANOUS_CODEX_ACCOUNT_HOME: join(home, 'synthetic-codex'),
          ...(process.env.ELANOUS_LLM_MODE ? { ELANOUS_LLM_MODE: process.env.ELANOUS_LLM_MODE } : {}),
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString();
        for (const line of out.split('\n')) {
          if (line.startsWith('{"mode"') || line.startsWith('{"class"')) {
            try { bootReceipt = JSON.parse(line); } catch { /* wait for complete JSON line */ }
          }
        }
      });
      child.stderr?.on('data', (d: Buffer) => { stderrTail = `${stderrTail}${d.toString()}`.slice(-700); });
      child.once('close', () => resolveClosed());
      return child;
    },
  };
  const fleetPolicy = loadWorkerFleetPolicy();
  const driverPolicy = fleetPolicy.drivers['child-harness']!;
  const driver = createChildHarnessFleetDriver(host, { env: cleanParentEnv, afterDone: null, salvagePushPolicy: null });
  let spawnedRef: string | null = null;
  try {
    const handle = await driver.spawn({ goal: 'Verify live capsule brain parity', owner: 'sim', params: { repo, workdir, brainEnv: pin } }, driverPolicy, () => {}, fleetPolicy);
    spawnedRef = handle.ref;
    await childClosed;
    if (!bootReceipt) throw Error(`No shipped launch-and-boot receipt: ${stderrTail}`);
    return bootReceipt;
  } catch (error) {
    const errClass = (error as { class?: string }).class;
    if (errClass) return { class: errClass, dispatchError: String(error) };
    throw error;
  } finally {
    if (spawnedRef) await driver.cleanup?.(spawnedRef, driverPolicy).catch(() => {});
  }
}

async function scene(id: string, ctx?: SimWorldScenarioContext) {
  const baseDir = ctx?.universeRoot ?? tmpdir();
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
      const brain = missionBrainFor(door, { backends: [], hqHost: 'hq', probe: () => null, relay: () => ({ why: 'none' }),
        ready: (host, c) => capsuleReady({ host, route: c.id, path: '' }, worker) }, { host: 'hand-a', native: true, relay: false, capsule: true });
      const pin = accountPinFor(false, policy.placement.account, () => ({ verdict: 'refused', provider: null, account: null, model: null, why: 'sim' }), undefined, brain);
      check(capsuleRouteProbe({}, true, '', () => '{"ready":true}') === false, 'A missing mission login marker must refuse an account pin');
      check(capsuleRouteProbe({}, false, '', () => '{"ready":false}') === false, 'A failed worker probe must refuse the route');
      check(capsuleRouteProbe({}, false, '', () => null) === null, 'No answer is no readiness');
      check(attempts.length === 2 && pin.env?.ELANOUS_LLM_MODEL === keyed.model, `Unavailable first route must fall to next fit: ${JSON.stringify({ attempts, pin, probeErrors, expected: keyed.model })}`);
      check((await boot(capsuleLaunchEnv(policy, pin, false))).mode === 'real', 'Fallback must boot live');
      const grokRoute = available.find(b => b.provider === 'grok')!;
      const supplyReceipt = await issueBrainReceipt(
        { who: 'sim', what: 'capsule', shape: 'code', how_many: 1, spot_ok: false, tierLadder: [grokRoute.name, ...(pin.ladder ?? [keyed.name])] },
        loadSupplyContract(),
        {
          resolve: (name) => resolveBrain(name),
          seed: seedBrainEnv,
          ping: async (b, bEnv) => {
            if (b.provider === 'grok') return { ok: false, toolCalls: 0, reason: 'grok not signed in on worker' };
            return capsuleRouteProbe(bEnv, false, '', worker) === true
              ? { ok: true, toolCalls: 1 }
              : { ok: false, toolCalls: 0, reason: 'missing credential on worker' };
          },
          now: () => Date.now(),
        },
      );
      check(supplyReceipt.ok && !('refused' in supplyReceipt) && supplyReceipt.receipt.brain.model === keyed.model,
        `Fallback must reach capsule brain supply without brain-supply-none: ${JSON.stringify(supplyReceipt)}`);
      const fallbackLive = await launchAndBootLive(baseDir, capsuleLaunchEnv(policy, pin, false), { liveReply: true });
      check(fallbackLive.mode === 'real' && fallbackLive.providerName === 'glm' && fallbackLive.reply === 'synthetic-glm-ok',
        `Fallback capsule launch must boot live glm brain: ${JSON.stringify(fallbackLive)}`);
    } finally { rmSync(probeHome, { recursive: true, force: true }); }
    return;
  }
  const env = capsuleLaunchEnv(policy, { account: null, why: 'synthetic brain receipt',
    env: { ELANOUS_LLM_PROVIDER: keyed.provider!, ELANOUS_LLM_MODEL: keyed.model } }, false);
  if (id.endsWith('-NO-CREDENTIAL')) {
    check((await boot(env, false)).class === 'brain', 'Missing worker credential must refuse before execution');
    check((await boot(env, true, true)).class === 'brain', 'Explicit fake must refuse production launch');
    check((await launchAndBootLive(baseDir, env, { credential: false })).class === 'brain', 'Shipped launch without worker credential must refuse');
    check((await launchAndBootLive(baseDir, env, { credential: true, fake: true })).class === 'brain', 'Shipped launch with fake LLM must refuse');
    return;
  }
  const codex = available.find(b => b.provider === policy.placement.account.provider)!;
  const grok = available.find(b => b.provider === 'grok')!;
  check(grok, 'Mix must provide a grok route');
  const grokEnv = capsuleLaunchEnv(policy, { account: null, why: 'synthetic grok route',
    env: { ELANOUS_LLM_PROVIDER: grok.provider!, ELANOUS_LLM_MODEL: grok.model } }, false);
  const codexEnv = { ...env, ELANOUS_LLM_PROVIDER: codex.provider!, ELANOUS_LLM_MODEL: codex.model,
    ELANOUS_LLM_MODE: 'real', ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1' };
  // Each launch has its own home, repository and credentials; none depends on another route.
  const results = await Promise.allSettled([
    boot(env), launchAndBootLive(baseDir, env, { liveReply: true }), boot(codexEnv),
    launchAndBootLive(baseDir, codexEnv, { liveReply: true }),
    launchAndBootLive(baseDir, grokEnv, { grokSignin: true, liveReply: true }),
  ] as const);
  const value = <T>(result: PromiseSettledResult<T>): T => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  };
  const [glmBoot, glmLive, codexBoot, codexLive, grokLive] = [
    value(results[0]), value(results[1]), value(results[2]), value(results[3]), value(results[4]),
  ];
  check(glmBoot.mode === 'real', 'Policy-selected API route must boot live');
  check(glmLive.mode === 'real' && glmLive.providerName === 'glm' && glmLive.available === true && glmLive.reply === 'synthetic-glm-ok',
    `Shipped launch with zai key and glm route must boot live brain: ${JSON.stringify(glmLive)}`);
  check(codexBoot.mode === 'real', 'Codex mirror route must boot live');
  check(codexLive.mode === 'real' && codexLive.providerName === 'openai-codex' && codexLive.available === true && codexLive.reply === 'synthetic-codex-ok',
    `Shipped launch with codex mirror must boot live brain: ${JSON.stringify(codexLive)}`);
  check(grokLive.mode === 'real' && grokLive.providerName === 'grok' && grokLive.available === true && grokLive.reply === 'synthetic-grok-ok',
    `Signed-in grok route must launch and answer live: ${JSON.stringify(grokLive)}`);
  check((await boot({ ...env, ELANOUS_LLM_PROVIDER: codex.provider!, ELANOUS_LLM_MODEL: codex.model,
    ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1' }, false)).class === 'brain', 'Access-only flag without a mirror must refuse');
  const relay = { ...env, ELANOUS_LLM_PROVIDER: available.find(b => b.provider === 'grok')!.provider!, ELANOUS_LLM_MODEL: 'hq:fixture',
    ELANOUS_BRAIN_RELAY_URL: 'http://relay.invalid:1' };
  const result = await boot(relay, false);
  check(result.mode === 'real' && result.url === relay.ELANOUS_BRAIN_RELAY_URL, 'Relay URL must survive config-dir boot');
  delete (relay as Record<string, string>).ELANOUS_BRAIN_RELAY_URL;
  check((await boot(relay, false)).class === 'brain', 'Lost relay pin must refuse production launch');
  let relaySeenBackend: string | null = null;
  const relayServer = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname === '/v1/brain/relay' && req.method === 'POST') {
        const body = await req.json() as { backend?: string };
        relaySeenBackend = body.backend ?? null;
        const ndjson = [
          JSON.stringify({ admitted: { backend: 'codex', ref: 'hq:codex', waitedMs: 0 } }),
          JSON.stringify({ event: { type: 'text', delta: 'synthetic-relay-ok' } }),
          JSON.stringify({ event: { type: 'finish', reason: 'stop' } }),
          JSON.stringify({ done: { usage: { inputTokens: 1, outputTokens: 1 }, ms: 1 } }),
        ].join('\n') + '\n';
        return new Response(ndjson, { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
      }
      return new Response('not found', { status: 404 });
    },
  });
  try {
    const relayUrl = `http://127.0.0.1:${relayServer.port}`;
    const hqCodex = { ...env, ELANOUS_LLM_PROVIDER: codex.provider!, ELANOUS_LLM_MODEL: 'hq:codex',
      ELANOUS_BRAIN_RELAY_URL: relayUrl, ELANOUS_BRAIN_RELAY_TOKEN: 'ebp_synthetic-relay-token' };
    const relayLive = await launchAndBootLive(baseDir, hqCodex, { credential: false, liveReply: true });
    check(relayLive.mode === 'real' && relayLive.url === relayUrl && relayLive.providerName === 'acp:hq'
      && relayLive.available === true && relayLive.reply === 'synthetic-relay-ok' && relaySeenBackend === 'codex',
      `hq:codex relay pin must keep URL across config-dir boot and boot live brain: ${JSON.stringify({ relayLive, relaySeenBackend })}`);
    const relayLost = { ...hqCodex };
    delete (relayLost as Record<string, string>).ELANOUS_BRAIN_RELAY_URL;
    check((await launchAndBootLive(baseDir, relayLost, { credential: false })).class === 'brain',
      'Lost hq:codex relay URL must refuse shipped launch');
  } finally {
    relayServer.stop(true);
  }
}

if (import.meta.main && process.argv.includes('--launch-and-boot')) {
  const home = process.env.ELANOUS_PARITY_HOME!;
  const pin = JSON.parse(process.env.ELANOUS_PARITY_PIN ?? '{}') as Record<string, string>;
  const liveReply = process.env.ELANOUS_PARITY_LIVE === '1';
  console.log(JSON.stringify(await runShippedLaunchAndBoot(home, pin, liveReply)));
}

if (import.meta.main && process.argv.includes('--boot')) {
  try {
    applyCliUniverseFlags();
    if (process.argv.includes('--live-reply')) {
      const provider = resolveDefaultProvider(process.env.ELANOUS_LLM_MODEL);
      let reply = '';
      if (['glm', 'acp:hq', 'grok', 'openai-codex'].includes(provider.name)) {
        const origFetch = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (reqUrl === ZAI_CODING_PLAN_URL) {
            const sse = 'data: {"choices":[{"delta":{"content":"synthetic-glm-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
            return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
          }
          if (reqUrl === `${GROK_SUBSCRIPTION_BASE_URL}/chat/completions`) {
            const headers = new Headers(init?.headers);
            if (headers.get('authorization') !== 'Bearer synthetic-grok-token') throw Error('Grok did not use the synthetic subscription');
            return new Response('data: {"choices":[{"delta":{"content":"synthetic-grok-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
          }
          if (reqUrl === 'https://chatgpt.com/backend-api/codex/responses') {
            const headers = new Headers(init?.headers);
            if (headers.get('authorization') !== 'Bearer synthetic-access') throw Error('Codex did not use the synthetic mirror');
            return new Response('data: {"type":"response.output_text.delta","delta":"synthetic-codex-ok"}\n\ndata: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":1}}}\n\n', { headers: { 'content-type': 'text/event-stream' } });
          }
          if (reqUrl.startsWith('http://127.0.0.1:')) return origFetch(input, init);
          throw Error(`Unexpected network call in sim: ${reqUrl}`);
        }) as typeof fetch;
        try {
          for await (const ev of provider.streamChat!([{ role: 'user', content: 'ping' }], { model: process.env.ELANOUS_LLM_MODEL })) {
            if (ev.type === 'text') reply += ev.delta;
          }
        } finally {
          globalThis.fetch = origFetch;
        }
      }
      console.log(JSON.stringify({ mode: process.env.ELANOUS_LLM_MODE ?? 'real', url: process.env.ELANOUS_BRAIN_RELAY_URL, providerName: provider.name, available: provider.available(), reply }));
      console.log(JSON.stringify({ stage: 'pr-opened', ok: true, prNumber: 42, prUrl: 'https://github.com/fixture/repo/pull/42' }));
    } else {
      console.log(JSON.stringify({ mode: process.env.ELANOUS_LLM_MODE ?? 'real', url: process.env.ELANOUS_BRAIN_RELAY_URL }));
    }
  } catch (error) { console.log(JSON.stringify({ class: (error as { class?: string }).class, error: String(error) })); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [core, `${core}-LOGIN-LOSS`, `${core}-NO-CREDENTIAL`].map(id => ({
  id, title: id === core ? 'Mix route and relay boot remain live' : id.endsWith('LOGIN-LOSS')
    ? 'Worker login loss selects the next fit route' : 'Missing credentials and fake mode refuse production execution',
  async run(ctx) { try { await scene(id, ctx); return { ok: true }; } catch (e) { return { ok: false, diff: String(e) }; } },
}));

import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { loadFreshCodexAuthState } from './codex.js';
import { _setCodexAccountOutboundSenderForTesting, autoConsumeCodexResetCredit, listCodexAccountsInStore, resolveCodexAccountForRun } from './codex-account-store.js';
import { debug } from '../debug/log.js';
import { _explainAndLogFallbackCandidatesForTest, codexOAuthAvailable, getProvider } from '../llm.js';
import { collectCodexMirrorCredentials, CODEX_OWNER_MIRROR_RELATIVE_PATH, CODEX_OWNER_MIRROR_REQUIRED, codexAccountReadStorePath, codexOwnerMirrorAuthPath, isCodexTokenOwnerHost, shouldUseCodexOwnerMirror, readCodexOwnerAccessMirror } from './codex-owner-mirror.js';
import { withFakeFetchDevice } from '../ux-sim/fake-fetch.js';
import { setUserConfigOverlay } from '../user-config/reader.js';
import * as instance from '../instance/resolve.js';
import { detectProviders } from '../llm/provider-detect.js';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';

const oldEnv = {
  home: process.env.HOME,
  xdg: process.env.XDG_CONFIG_HOME,
  state: process.env.ELANOUS_STATE_DIR,
  source: process.env.ELANOUS_STATE_DIR_SOURCE,
  account: process.env.ELANOUS_CODEX_ACCOUNT,
  runId: process.env.ELANOUS_RUN_ID,
  accessOnly: process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY,
  remoteMirrorPath: process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH,
  codexHome: process.env.CODEX_HOME,
  bunTest: process.env.BUN_TEST,
  testRunner: process.env.ELANOUS_TEST_RUNNER,
  nodeEnv: process.env.NODE_ENV,
  llmMode: process.env.ELANOUS_LLM_MODE,
  testHome: process.env.ELANOUS_TEST_HOME,
};
const roots: string[] = [];
let restoreHostRoot: (() => void) | undefined;
const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-owner-mirror-'));
  roots.push(root);
  const hostRoot = instance.prodInstanceRoot(root);
  const hostRootSpy = spyOn(instance, 'prodInstanceRoot').mockReturnValue(hostRoot);
  restoreHostRoot = () => hostRootSpy.mockRestore();
  process.env.XDG_CONFIG_HOME = root;
  process.env.ELANOUS_LLM_MODE = 'real';
  delete process.env.ELANOUS_TEST_HOME;
  delete process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH;
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
  delete process.env.ELANOUS_STATE_DIR_SOURCE;
  delete process.env.ELANOUS_CODEX_ACCOUNT;
  delete process.env.ELANOUS_RUN_ID;
  delete process.env.CODEX_HOME;
  process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
  mkdirSync(join(root, 'state', 'remote-parent-credentials', 'cli-mirror'), { recursive: true });
  return { root, hostRoot, path: join(root, 'state', CODEX_OWNER_MIRROR_RELATIVE_PATH) };
};
const jwt = (exp: number) => `e30.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.sig`;
const writeMirror = (path: string, accessToken: string, expiresAt: number, refreshToken = '', refreshSnake = '', authMode = 'chatgpt') => writeFileSync(path, JSON.stringify({
  version: 1,
  providers: { 'openai-codex': { authMode, tokens: {
    accessToken, refreshToken, refresh_token: refreshSnake, expiresAt, tokenType: 'Bearer',
  } } },
}));

afterEach(() => {
  restoreHostRoot?.();
  restoreHostRoot = undefined;
  setUserConfigOverlay(null);
  _setCodexAccountOutboundSenderForTesting(null);
  for (const [key, value] of Object.entries({ HOME: oldEnv.home, XDG_CONFIG_HOME: oldEnv.xdg, ELANOUS_STATE_DIR: oldEnv.state,
    ELANOUS_STATE_DIR_SOURCE: oldEnv.source, ELANOUS_CODEX_ACCOUNT: oldEnv.account, ELANOUS_RUN_ID: oldEnv.runId })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  if (oldEnv.accessOnly === undefined) delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
  else process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = oldEnv.accessOnly;
  if (oldEnv.remoteMirrorPath === undefined) delete process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH;
  else process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = oldEnv.remoteMirrorPath;
  for (const [key, value] of Object.entries({ CODEX_HOME: oldEnv.codexHome, BUN_TEST: oldEnv.bunTest,
    ELANOUS_TEST_RUNNER: oldEnv.testRunner, NODE_ENV: oldEnv.nodeEnv, ELANOUS_LLM_MODE: oldEnv.llmMode,
    ELANOUS_TEST_HOME: oldEnv.testHome })) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("remote direct Codex uses the owner's access-only mirror", () => {
  test('remote --test child selects the host mirror before expired isolated auth without refresh', async () => {
    const { root, hostRoot } = fixture();
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    process.env.ELANOUS_TEST_HOME = join(root, 'state');
    setUserConfigOverlay((config) => ({ ...config,
      llm: { ...config.llm, codexTokenOwnerHost: 'fixture-owner' },
      hq: { ...config.hq, hostName: 'fixture-remote' },
    }));
    const stalePath = join(root, 'state', 'auth.json');
    writeMirror(stalePath, 'stale-isolated-access', Date.now() - 60_000, 'stale-refresh', 'stale-refresh');
    const mirrorPath = join(root, 'synthetic-host', 'auth.json');
    mkdirSync(join(root, 'synthetic-host'), { recursive: true });
    const fresh = Date.now() + 60 * 60_000;
    writeMirror(mirrorPath, jwt(Math.floor(fresh / 1000)), fresh);
    expect(codexOwnerMirrorAuthPath()).toBe(join(hostRoot, CODEX_OWNER_MIRROR_RELATIVE_PATH));
    expect(codexAccountReadStorePath(stalePath)).toBe(join(hostRoot, CODEX_OWNER_MIRROR_RELATIVE_PATH));
    const discoveryReads: string[] = [];
    const detected = await detectProviders({ env: { HOME: root, PATH: '' }, home: root,
      readFile: async (file) => {
        discoveryReads.push(file);
        if (file !== codexOwnerMirrorAuthPath()) throw new Error('fixture file absent');
        return await Bun.file(mirrorPath).text();
      },
      isFile: async () => false, isDirectory: async () => false, access: async () => false,
      runCli: async () => { throw new Error('no CLI'); },
    });
    expect(discoveryReads).toContain(codexOwnerMirrorAuthPath());
    expect(discoveryReads).not.toContain(stalePath);
    expect(detected.some((entry) => entry.provider === 'openai-codex' && entry.auth === 'oauth')).toBe(true);
    let networkCalls = 0;
    // Select this fixture's account, not the host's preferred account (which may be `team`/`third`).
    process.env.ELANOUS_CODEX_ACCOUNT = 'default';
    const state = await loadFreshCodexAuthState({ ownerMirrorPath: mirrorPath,
      fetchImpl: (async () => { networkCalls++; throw new Error('network forbidden'); }) as unknown as typeof fetch });
    expect(state?.tokens.accessToken).toBe(jwt(Math.floor(fresh / 1000)));
    expect(state?.tokens.refreshToken).toBe('');
    expect(networkCalls).toBe(0);
    rmSync(mirrorPath);
    await expect(loadFreshCodexAuthState({ ownerMirrorPath: mirrorPath,
      fetchImpl: (async () => { networkCalls++; throw new Error('network forbidden'); }) as unknown as typeof fetch }))
      .rejects.toThrow(CODEX_OWNER_MIRROR_REQUIRED);
    expect(networkCalls).toBe(0);
  });

  for (const own of [false, true]) test(`access-only explicit ${own ? 'own mirror wins' : 'missing mirror reads host'}`, () => {
    const { root, path } = fixture();
    const host = join(root, '.elanous', 'remote-parent-credentials', 'cli-mirror', 'auth.json');
    mkdirSync(join(root, '.elanous', 'remote-parent-credentials', 'cli-mirror'), { recursive: true });
    const expires = Math.floor(Date.now() / 1000 + 3600) * 1000;
    writeMirror(host, jwt(expires / 1000 + 1), expires);
    if (own) writeMirror(path, jwt(expires / 1000), expires);
    const modulePath = join(import.meta.dir, 'codex-owner-mirror.ts');
    const script = `import { codexOwnerMirrorAuthPath, readCodexOwnerAccessMirror } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify({path: codexOwnerMirrorAuthPath(), token: readCodexOwnerAccessMirror('openai-codex').tokens.accessToken}));`;
    const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, HOME: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_LLM_MODE: 'real', ELANOUS_TEST_HOME: '', CODEX_HOME: '', ELANOUS_REMOTE_CODEX_MIRROR_PATH: '' } });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ path: own ? path : host, token: jwt(expires / 1000 + (own ? 0 : 1)) });
  });

  test.each([
    ['derived owner child without test markers reads the owner store', 'unmarked'],
    ['owner host capsule child with ELANOUS_TEST_HOME and real mode reads the owner store', 'capsule'],
    ['owner host placed review child with a test-state root reads the owner store', 'review'],
  ] as const)('%s', (_title, kind) => {
    const { root } = fixture();
    const prod = join(root, '.elanous');
    const mirror = join(prod, CODEX_OWNER_MIRROR_RELATIVE_PATH);
    const ownerStore = join(prod, 'auth.json');
    mkdirSync(join(mirror, '..'), { recursive: true });
    const now = Date.now();
    const auth = (expiresAt: number) => ({
      authMode: 'chatgpt', accountUuid: 'fixture-account',
      tokens: { accessToken: 'fixture-access', refreshToken: '', refresh_token: '', expiresAt },
    });
    writeFileSync(mirror, JSON.stringify({ providers: {
      'openai-codex': auth(now + 86_400_000),
      'openai-codex:team': auth(now - 86_400_000),
      'openai-codex:third': auth(now - 86_400_000),
    } }));
    const thirdHome = join(root, 'third');
    mkdirSync(thirdHome);
    writeFileSync(join(thirdHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: {
      account_id: 'fixture-account', access_token: jwt(Math.floor((now + 86_400_000) / 1000)), refresh_token: 'fixture-refresh',
    } }));
    writeFileSync(ownerStore, JSON.stringify({ providers: {
      'openai-codex:team': { ...auth(now + 86_400_000), codexHome: join(root, 'team') },
      'openai-codex:third': { ...auth(now + 86_400_000), codexHome: thirdHome, tokens: { ...auth(now).tokens, expiresAt: null } },
    } }));
    writeFileSync(join(prod, 'config.json'), JSON.stringify({ hq: { hostName: 'host-a' },
      llm: { codexTokenOwnerHost: 'host-a' } }));
    const script = `
      import { debug } from './src/debug/log.ts';
      import { codexAccountReadStorePath, derivedCodexOwnerStorePath } from './src/oauth/codex-owner-mirror.ts';
      import { applyCliUniverseFlags } from './src/cli/universe-flags.ts';
      import { loadFreshCodexAuthState } from './src/oauth/codex.ts';
      import { setTestStateRoot } from './src/nexus/paths.ts';
      debug.setFileEnabled(false);
      if (process.env.ELANOUS_REVIEW_PLACED === '1') setTestStateRoot(process.env.ELANOUS_STATE_DIR);
      if (process.env.ELANOUS_HARNESS_ENTRANCE) {
        process.argv.push('--config-dir', process.env.ELANOUS_STATE_DIR);
        applyCliUniverseFlags();
      }
      if (process.env.FIXTURE_ISOLATED) {
        if (derivedCodexOwnerStorePath() !== undefined) throw new Error('isolated child discovered host owner store');
        console.log('isolated');
        process.exit(0);
      }
      if (process.env.ELANOUS_LLM_MODE !== 'real') throw new Error('owner child lost real mode');
      const ownerStore = derivedCodexOwnerStorePath();
      const discovery = codexAccountReadStorePath(process.env.ELANOUS_STATE_DIR + '/auth.json');
      const selected = [];
      for (const name of ['team', 'third']) {
        process.env.ELANOUS_CODEX_ACCOUNT = name;
        const auth = await loadFreshCodexAuthState({
          onSelectedAccount: (key, path) => selected.push([key, path]),
          fetchImpl: () => { throw new Error('network forbidden'); },
        });
        if (!auth || auth.tokens.refreshToken) throw new Error('missing fixture access-only view');
      }
      console.log(JSON.stringify({ ownerStore, discovery, selected }));
    `;
    const state = join(root, kind === 'capsule' ? '.elanous-test' : 'state');
    const env: NodeJS.ProcessEnv = {
      HOME: root, PATH: process.env.PATH, ELANOUS_STATE_DIR: state,
      ...(kind === 'capsule' ? {
        ELANOUS_TEST_HOME: state, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
      } : {}),
      ...(kind === 'review' ? { ELANOUS_REVIEW_PLACED: '1' } : {}),
      ELANOUS_STATE_DIR_SOURCE: 'derived', ELANOUS_LLM_MODE: 'real',
    };
    const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env });
    expect([child.status, child.stderr]).toEqual([0, '']);
    expect(JSON.parse(child.stdout)).toEqual({
      ownerStore, discovery: ownerStore, selected: [['openai-codex:team', ownerStore], ['openai-codex:third', ownerStore]],
    });
    for (const override of [
      { ELANOUS_STATE_DIR_SOURCE: 'test' },
      { ELANOUS_LLM_MODE: 'fake' },
      { ELANOUS_TEST_HOME: state, ELANOUS_HARNESS_ENTRANCE: '', ELANOUS_REVIEW_PLACED: '' },
    ]) {
      const isolated = spawnSync(process.execPath, ['-e', script], {
        encoding: 'utf8', env: { ...env, ...override, FIXTURE_ISOLATED: '1' },
      });
      expect([isolated.status, isolated.stdout.trim(), isolated.stderr]).toEqual([0, 'isolated', '']);
    }
  });

  test('normal fleet remote retains its custom state-root mirror for resolver and discovery', async () => {
    const { root, path } = fixture();
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    delete process.env.ELANOUS_TEST_HOME;
    process.env.NODE_ENV = 'production';
    setUserConfigOverlay((config) => ({ ...config,
      llm: { ...config.llm, codexTokenOwnerHost: 'fixture-owner' },
      hq: { ...config.hq, hostName: 'fixture-remote' },
    }));
    const expiresAt = Math.floor(Date.now() / 1000 + 3600) * 1000;
    const accessToken = jwt(expiresAt / 1000);
    writeMirror(path, accessToken, expiresAt);
    expect(codexOwnerMirrorAuthPath()).toBe(path);
    expect(codexAccountReadStorePath(join(root, 'state', 'auth.json'))).toBe(path);
    process.env.NODE_ENV = 'test';
    expect(codexOwnerMirrorAuthPath()).toBe(path);
    process.env.NODE_ENV = 'production';
    const state = await loadFreshCodexAuthState({
      fetchImpl: (async () => { throw new Error('normal remote must not refresh'); }) as unknown as typeof fetch,
    });
    expect(state?.tokens.accessToken).toBe(accessToken);
    const reads: string[] = [];
    const detected = await detectProviders({ env: { HOME: root, PATH: '' }, home: root,
      readFile: async (file) => { reads.push(file); return await Bun.file(file).text(); },
      isFile: async () => false, isDirectory: async () => false, access: async () => false,
      runCli: async () => { throw new Error('no CLI'); },
    });
    expect(reads).toContain(path);
    expect(detected.some((entry) => entry.provider === 'openai-codex' && entry.auth === 'oauth')).toBe(true);
  });
  test('explicit --test custom root uses the host mirror through the CLI test-state marker', () => {
    const { root, hostRoot } = fixture();
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    delete process.env.ELANOUS_TEST_HOME;
    process.env.NODE_ENV = 'production';
    setUserConfigOverlay((config) => ({ ...config,
      llm: { ...config.llm, codexTokenOwnerHost: 'fixture-owner' },
      hq: { ...config.hq, hostName: 'fixture-remote' },
    }));
    const priorTestRoot = getTestStateRoot();
    try {
      setTestStateRoot(join(root, 'state'));
      expect(codexOwnerMirrorAuthPath()).toBe(join(hostRoot, CODEX_OWNER_MIRROR_RELATIVE_PATH));
    } finally {
      setTestStateRoot(priorTestRoot ?? null);
    }
  });
  test('mirror accounts are first-class rotation candidates and an expiring one is excluded', async () => {
    _setCodexAccountOutboundSenderForTesting(() => true);
    const { path } = fixture();
    const now = Date.now();
    const fresh = now + 4 * 60 * 60_000;
    const near = now + 60_000;
    const providers = Object.fromEntries(([['openai-codex', near], ['openai-codex:team', fresh], ['openai-codex:third', fresh]] as const).map(([key, exp]) => [key, {
      source: 'mirror', authMode: 'chatgpt', codexHome: join(path, key),
      tokens: { accessToken: jwt(Math.floor(Number(exp) / 1000)), refreshToken: '', refresh_token: '', expiresAt: exp },
    }]));
    writeFileSync(path, JSON.stringify({ version: 1, providers }));
    expect(listCodexAccountsInStore(path, now).map((a) => a.name)).toEqual(['team', 'third']);
    expect(listCodexAccountsInStore().map((a) => a.name)).toEqual(['team', 'third']);
    expect(['team', 'third']).toContain(resolveCodexAccountForRun(process.env, { storePath: path }).name);
    process.env.ELANOUS_CODEX_ACCOUNT = 'team';
    expect(resolveCodexAccountForRun(process.env, { storePath: path }).name).toBe('team');
    delete process.env.ELANOUS_CODEX_ACCOUNT;
    process.env.ELANOUS_RUN_ID = 'run-mirror-expiry-fixture';
    expect(resolveCodexAccountForRun().name).toBe('team');
    providers['openai-codex:team'].tokens.expiresAt = near;
    writeFileSync(path, JSON.stringify({ version: 1, providers }));
    expect(resolveCodexAccountForRun().name).toBe('third');
    let calls = 0;
    const result = await autoConsumeCodexResetCredit({ storePath: path, list: async () => { calls++; throw new Error('remote list forbidden'); }, consume: async () => { calls++; throw new Error('remote consume forbidden'); } });
    expect(result).toEqual({ consumed: false, reason: 'mirror-read-only' });
    expect(calls).toBe(0);
  });
  test('default owner mirror path follows the resolved state root', () => {
    const { path } = fixture();
    expect(codexOwnerMirrorAuthPath()).toBe(path);
  });

  test('explicit CODEX_HOME wins for access-only hosts and native access-only mirror tokens are accepted', async () => {
    const { root, path: fallbackPath } = fixture();
    const home = join(root, 'remote-parent-credentials', 'cli-mirror', 'codex-default');
    mkdirSync(home, { recursive: true });
    process.env.CODEX_HOME = relative(process.cwd(), home);
    const expiresAt = Math.floor(Date.now() / 1000 + 3600);
    const accessToken = jwt(expiresAt);
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: {
      access_token: accessToken, refresh_token: '', account_id: 'mirror-account',
    } }));

    expect(codexOwnerMirrorAuthPath()).toBe(join(home, 'auth.json'));
    expect(codexOwnerMirrorAuthPath()).not.toBe(fallbackPath);
    expect(readCodexOwnerAccessMirror('openai-codex')).toMatchObject({
      source: 'mirror', authMode: 'chatgpt', accountUuid: 'mirror-account',
      tokens: { accessToken, refreshToken: '', expiresAt: expiresAt * 1000 },
    });
    expect(codexOAuthAvailable()).toBe(true);
    const provider = getProvider('gpt-6.1-terra');
    expect(provider.name).toBe('openai-codex');
    expect(provider.available()).toBe(true);
    const state = await loadFreshCodexAuthState();
    expect(state?.tokens.accessToken).toBe(accessToken);
    await withFakeFetchDevice([{ url: 'https://chatgpt.com/backend-api/codex/responses', method: 'POST', response: request => {
      expect(request.headers.authorization).toBe(`Bearer ${accessToken}`);
      expect(JSON.parse(String(request.body)).model).toBe('gpt-6.1-terra');
      return new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`, {
        status: 200, headers: { 'content-type': 'text/event-stream' },
      });
    } }], async (device) => {
      for await (const _event of provider.streamChat!([{ role: 'user', content: 'review prompt' }], { model: 'gpt-6.1-terra' })) { /* consume response */ }
      expect(device.calls()).toHaveLength(1);
    });
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: {
      access_token: accessToken, refresh_token: 'must-not-refresh-locally',
    } }));
    expect(() => readCodexOwnerAccessMirror('openai-codex')).toThrow('reason=refresh-not-empty');
  });

  test('a standalone local Codex login is usable when no fleet owner is configured', async () => {
    const { root } = fixture();
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    delete process.env.BUN_TEST;
    delete process.env.ELANOUS_TEST_RUNNER;
    process.env.NODE_ENV = 'production';
    const home = join(root, 'codex-home');
    mkdirSync(home, { recursive: true });
    process.env.CODEX_HOME = home;
    const expiresAt = Math.floor(Date.now() / 1000 + 3600) * 1000;
    const accessToken = jwt(expiresAt / 1000);
    writeFileSync(join(home, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: accessToken, refresh_token: 'local-refresh-token', account_id: 'local-account' },
    }));

    const state = await loadFreshCodexAuthState({
      fetchImpl: (async () => { throw new Error('local unexpired login must not refresh'); }) as unknown as typeof fetch,
    });
    expect(state?.tokens.accessToken).toBe(accessToken);
  });

  test('Next TUI and provider share the standalone versus fleet mirror decision', () => {
    fixture();
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    expect(shouldUseCodexOwnerMirror({ llm: {} } as never, 'standalone')).toBe(false);
    expect(shouldUseCodexOwnerMirror({ llm: { codexTokenOwnerHost: 'mshq' } } as never, 'minih')).toBe(true);
    expect(shouldUseCodexOwnerMirror({ llm: { codexTokenOwnerHost: 'mshq' } } as never, 'mshq')).toBe(false);
    process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
    expect(shouldUseCodexOwnerMirror({ llm: {} } as never, 'standalone')).toBe(true);
  });

  test('access-only seats still require the owner mirror even when a local Codex file exists', async () => {
    const { root } = fixture();
    const home = join(root, 'codex-home');
    mkdirSync(home, { recursive: true });
    process.env.CODEX_HOME = home;
    const expiresAt = Math.floor(Date.now() / 1000 + 3600) * 1000;
    writeFileSync(join(home, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: jwt(expiresAt / 1000), refresh_token: 'local-refresh-token', account_id: 'local-account' },
    }));

    await expect(loadFreshCodexAuthState()).rejects.toThrow('reason=refresh-not-empty');
  });

  test('remote child uses the parent-installed mirror when its isolated state root differs', async () => {
    const { path: derivedPath, root } = fixture();
    const parentMirrorRoot = join(root, 'pod-home', '.elanous');
    const parentMirror = join(parentMirrorRoot, CODEX_OWNER_MIRROR_RELATIVE_PATH);
    mkdirSync(join(parentMirrorRoot, 'remote-parent-credentials', 'cli-mirror'), { recursive: true, mode: 0o700 });
    const exp = Math.floor(Date.now() / 1000 + 3600) * 1000;
    writeMirror(parentMirror, jwt(exp / 1000), exp);
    process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = parentMirror;

    const pathLog = spyOn(debug, 'log').mockImplementation(() => {});
    expect(codexOwnerMirrorAuthPath()).toBe(parentMirror);
    expect(parentMirror).not.toBe(derivedPath);
    const pathEvent = pathLog.mock.calls.find(([category, event]) => category === 'llm.codex' && event === 'owner-mirror-path-compared');
    expect(pathEvent?.[2]).toMatchObject({ source: 'remote-explicit', explicitPathAccepted: true });
    expect(pathEvent?.[2]).not.toHaveProperty('path');
    pathLog.mockRestore();
    const state = await loadFreshCodexAuthState();
    expect(state?.tokens.accessToken).toBe(jwt(exp / 1000));
  });

  test('remote Codex provider availability checks the access-only mirror', () => {
    const { root } = fixture();
    const mirrorPath = join(root, 'pod-home', '.elanous', CODEX_OWNER_MIRROR_RELATIVE_PATH);
    mkdirSync(join(root, 'pod-home', '.elanous', 'remote-parent-credentials', 'cli-mirror'), { recursive: true });
    const exp = Math.floor(Date.now() / 1000 + 3600) * 1000;
    writeMirror(mirrorPath, jwt(exp / 1000), exp);
    process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = mirrorPath;
    expect(codexOAuthAvailable()).toBe(true);
    expect(_explainAndLogFallbackCandidatesForTest([], ['codex-rotate'])).toContain('openai-codex');
  });

  test('remote mirror override is ignored outside access-only children', () => {
    const { path, root } = fixture();
    process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = join(root, 'parent', CODEX_OWNER_MIRROR_RELATIVE_PATH);
    delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
    expect(codexOwnerMirrorAuthPath()).toBe(path);
  });

  test('Codex owner is relocatable and requires one explicit configured host', () => {
    fixture();
    expect(isCodexTokenOwnerHost({ llm: {}, hq: { hostName: 'mbp' } } as never, 'unknown')).toBe(false);
    expect(isCodexTokenOwnerHost({ llm: { codexTokenOwnerHost: 'mshq' }, hq: { hostName: 'MSHQ.local' } } as never, 'unknown')).toBe(true);
    expect(isCodexTokenOwnerHost({ llm: { codexTokenOwnerHost: 'mshq' }, hq: { hostName: 'msb1' } } as never, 'MacStudioB1')).toBe(false);
  });

  test('fresh access-only snapshot is returned without invoking refresh', async () => {
    const { path } = fixture();
    const exp = Math.floor(Date.now() / 1000 + 3600) * 1000;
    writeMirror(path, jwt(exp / 1000), exp);
    let refreshCalls = 0;
    const state = await loadFreshCodexAuthState({ ownerMirrorPath: path,
      fetchImpl: (async () => { refreshCalls++; throw new Error('unexpected refresh'); }) as unknown as typeof fetch });
    expect(state?.tokens.accessToken).toBe(jwt(exp / 1000));
    expect(state?.tokens.refreshToken).toBe('');
    expect(refreshCalls).toBe(0);
  });

  test('missing and expired snapshots fail with the owner re-mirror instruction', () => {
    const { path } = fixture();
    expect(() => readCodexOwnerAccessMirror('openai-codex', { path })).toThrow(CODEX_OWNER_MIRROR_REQUIRED);
    writeMirror(path, jwt(Math.floor(Date.now() / 1000 + 3600)), Date.now() + 60 * 60_000, 'present', 'present');
    expect(() => readCodexOwnerAccessMirror('openai-codex', { path })).toThrow(CODEX_OWNER_MIRROR_REQUIRED);
    const exp = Math.floor(Date.now() / 1000 - 1) * 1000;
    writeMirror(path, jwt(exp / 1000), exp);
    expect(() => readCodexOwnerAccessMirror('openai-codex', { path })).toThrow(CODEX_OWNER_MIRROR_REQUIRED);
  });

  test('mirror rejection reports a distinct reason without exposing token or raw path', () => {
    const { path, root } = fixture();
    const eventLog = spyOn(debug, 'log');
    const expectReason = (reason: string) => {
      try { readCodexOwnerAccessMirror('openai-codex', { path }); }
      catch (error) {
        expect((error as Error).message).toContain(`reason=${reason}`);
        expect((error as Error).message).toContain('storeKey=openai-codex');
        expect((error as Error).message).toMatch(/rootSha256=[a-f0-9]{16}/);
        expect((error as Error).message).not.toContain(root);
        expect((error as Error).message).not.toContain('secret');
        const event = eventLog.mock.calls.find(([category, name, data]) => category === 'llm.codex'
          && name === 'owner-mirror-rejected' && (data as { reason?: string } | undefined)?.reason === reason);
        expect(event?.[2]).toMatchObject({ reason, storeKey: 'openai-codex' });
        expect(event?.[2]).not.toHaveProperty('path');
        return;
      }
      throw new Error(`expected mirror rejection: ${reason}`);
    };

    expectReason('missing-file');
    writeFileSync(path, '{');
    expectReason('invalid-json');
    rmSync(path);
    mkdirSync(path);
    expectReason('read-error');
    rmSync(path, { recursive: true });
    writeFileSync(path, JSON.stringify({ version: 1, providers: {} }));
    expectReason('no-access');
    writeMirror(path, jwt(Math.floor(Date.now() / 1000 + 3600)), Date.now() + 60 * 60_000, '', '', 'api');
    expectReason('authMode');
    writeMirror(path, '', Date.now() + 60 * 60_000);
    expectReason('no-access');
    writeFileSync(path, JSON.stringify({ version: 1, providers: { 'openai-codex': {
      authMode: 'chatgpt', tokens: { accessToken: jwt(Math.floor(Date.now() / 1000 + 3600)), expiresAt: Date.now() + 60 * 60_000 },
    } } }));
    expectReason('refresh-missing');
    writeMirror(path, jwt(Math.floor(Date.now() / 1000 + 3600)), Date.now() + 60 * 60_000, 'refresh', '');
    expectReason('refresh-not-empty');
    writeMirror(path, jwt(Math.floor(Date.now() / 1000 - 1)), Date.now() - 1000);
    expectReason('expiry');
    eventLog.mockRestore();
  });
});

describe('collectCodexMirrorCredentials (REMOTE-MIRROR-SKIP-UNUSABLE 11-05)', () => {
  class Expiring extends Error { constructor(readonly account: string, readonly hoursLeft: number) { super(`openai-codex:${account} expiring`); } }

  test('provider-only push keeps the exact Codex skip reasons', () => {
    const result = collectCodexMirrorCredentials(['default', 'team'], (name) => {
      if (name === 'default') throw new Expiring(name, 0.4);
      throw new Error('unavailable');
    }, { allowEmpty: true });
    expect(result).toEqual({ mirrors: [], skipped: [
      { account: 'default', reason: 'access-expiring' },
      { account: 'team', reason: 'credential-unavailable' },
    ] });
  });

  test('an expiring default does not drop the fresh team and third mirrors', () => {
    const logs: unknown[][] = [];
    const spy = spyOn(debug, 'log').mockImplementation((...args: unknown[]) => { logs.push(args); });
    try {
      const { mirrors, skipped } = collectCodexMirrorCredentials(['default', 'team', 'third'], (name) => {
        if (name === 'default') throw new Expiring(name, 0.4);
        return { elanousAuth: `e-${name}`, codexAuth: `c-${name}` };
      });
      expect(mirrors.map((m) => m.account)).toEqual(['team', 'third']);
      expect(mirrors[0]).toEqual({ account: 'team', elanousAuth: 'e-team', codexAuth: 'c-team' });
      expect(skipped).toEqual([{ account: 'default', reason: 'access-expiring' }]);
      expect(logs.some((a) => a[0] === 'llm.codex' && a[1] === 'owner-mirror-push-skipped')).toBe(true);
    } finally { spy.mockRestore(); }
  });

  test('other credential errors are skipped as credential-unavailable', () => {
    const { mirrors, skipped } = collectCodexMirrorCredentials(['team', 'third'], (name) => {
      if (name === 'team') throw new Error('auth_mode must be explicitly chatgpt');
      return { v: name };
    });
    expect(mirrors).toEqual([{ v: 'third', account: 'third' }]);
    expect(skipped).toEqual([{ account: 'team', reason: 'credential-unavailable' }]);
  });

  test('nothing shippable is still an error that names each reason', () => {
    expect(() => collectCodexMirrorCredentials(['default'], (name) => { throw new Expiring(name, 1); }))
      .toThrow('default=access-expiring');
  });
});

/** HQ's answer for this fixture host: the default account may bill credits (without an answer it is refused · CODEX-PAID-REFUSE-UNREAD). */
function hqAllowsDefault(root: string): string {
  const file = join(root, 'hq-allows-default.jsonl');
  const at = new Date();
  writeFileSync(file, `${JSON.stringify({ event: 'llm-override', op: 'set', id: 'ovr-fixture', by: 'OP', at: at.toISOString(),
    scope: 'openai-codex:default', action: 'credits_allow', why: 'fixture', until: new Date(at.getTime() + 3_600_000).toISOString() })}\n`);
  return file;
}

for (const [kind, title] of [
  ['access-only', 'an access-only derived child without real mode reads the host mirror'],
  ['test-state', 'an unmarked derived child with a test-state root reads the host mirror'],
  ['explicit-path', 'owner host capsule child with an explicit remote mirror path reads that mirror first'],
] as const) {
  test(title, () => {
    const home = mkdtempSync(join(tmpdir(), 'fleet-capsule-owner-'));
    roots.push(home);
    const capsule = join(home, 'capsule', '.elanous-test');
    const mirror = join(home, '.elanous', 'remote-parent-credentials', 'cli-mirror', 'auth.json');
    mkdirSync(capsule, { recursive: true });
    mkdirSync(join(mirror, '..'), { recursive: true });
    const hour = 60 * 60_000;
    const explicitMirror = join(home, 'remote-auth.json');
    const expected = kind === 'explicit-path' ? explicitMirror : mirror;
    writeMirror(expected, 'fixture-access', Date.now() + hour);
    if (kind === 'explicit-path') {
      writeMirror(mirror, 'fixture-access', Date.now() - hour);
      writeMirror(join(home, '.elanous', 'auth.json'), 'fixture-access', Date.now() + hour);
    }
    writeFileSync(join(home, '.elanous', 'config.json'), JSON.stringify({
      hq: { hostName: 'host-a' }, llm: { codexTokenOwnerHost: 'host-a' },
    }));
    const script = `
      import assert from 'node:assert/strict';
      import { readdirSync } from 'node:fs';
      import { applyConfigDirFlagFromArgv } from ${JSON.stringify(join(import.meta.dir, '../cli/config-dir-flag.ts'))};
      import { debug } from ${JSON.stringify(join(import.meta.dir, '../debug/log.ts'))};
      import { codexOAuthAvailable } from ${JSON.stringify(join(import.meta.dir, '../llm.ts'))};
      import { codexOwnerMirrorAuthPath, derivedCodexOwnerStorePath } from ${JSON.stringify(join(import.meta.dir, 'codex-owner-mirror.ts'))};
      import { readCodexOwnerMirrorForRun } from ${JSON.stringify(join(import.meta.dir, 'codex.ts'))};
      import { setTestStateRoot } from ${JSON.stringify(join(import.meta.dir, '../nexus/paths.ts'))};
      debug.setFileEnabled(false);
      applyConfigDirFlagFromArgv();
      ${kind === 'test-state' ? `setTestStateRoot(${JSON.stringify(capsule)});` : ''}
      const before = readdirSync(${JSON.stringify(capsule)});
      assert.equal(derivedCodexOwnerStorePath(), undefined);
      assert.equal(codexOwnerMirrorAuthPath(), ${JSON.stringify(expected)});
      assert.equal(readCodexOwnerMirrorForRun().storePath, ${JSON.stringify(expected)});
      assert.equal(codexOAuthAvailable(), true);
      // the account policy loader notes its revision; the login store itself stays untouched
      assert.deepEqual(readdirSync(${JSON.stringify(capsule)}).filter(f => !['context-bus', 'resource-facts'].includes(f)), before);
    `;
    const probe = spawnSync(process.execPath, ['-e', script, '--', '--config-dir', capsule], {
      cwd: home,
      env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, NODE_ENV: 'production',
        ELANOUS_STATE_DIR: capsule, ELANOUS_STATE_DIR_SOURCE: 'derived',
        ELANOUS_REMOTE_CODEX_ACCESS_ONLY: kind === 'test-state' ? '' : '1',
        ...(kind === 'explicit-path' ? {
          ELANOUS_REMOTE_CODEX_MIRROR_PATH: explicitMirror, ELANOUS_LLM_MODE: 'real',
          ELANOUS_TEST_HOME: capsule, ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        } : {}),
        ELANOUS_CODEX_ACCOUNT: 'default', RESOURCE_FACTS_LEDGER: hqAllowsDefault(home),
      },
      encoding: 'utf8',
    });
    expect(probe.status, probe.stderr).toBe(0);
  });
}

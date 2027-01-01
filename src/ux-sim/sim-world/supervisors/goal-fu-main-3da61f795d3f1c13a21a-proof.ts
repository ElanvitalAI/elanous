// GOAL-FU-MAIN-3DA61F795D3F1C13A21A-PROOF — Remote shareable Codex mirror fake 401 marks only the selected store health file
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type StoreKind = 'config-dir' | 'default-root' | 'mirror';

const NAMES: readonly StoreKind[] = ['config-dir', 'default-root', 'mirror'];
const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function childEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ['PATH', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  env.HOME = home;
  env.NODE_ENV = 'production';
  env.ELANOUS_LLM_MODE = 'real';
  env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
  env.ELANOUS_CODEX_ACCOUNT = 'team';
  env.ELANOUS_CODEX_ACCOUNT_HOME = join(home, 'team-home');
  return env;
}

function mod(relFromSrc: string): string {
  return JSON.stringify(join(REPO_ROOT, 'src', relFromSrc));
}

function isolatedScript(source: StoreKind): string {
  return `
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from ${mod('elanous-config-dir.ts')};
import { setUserConfigOverlay } from ${mod('user-config.ts')};
import { getProviderForConfig } from ${mod('llm.ts')};
import { catalogRouteModelId } from ${mod('kit/resource-facts/llm-catalog.ts')};
import { authStorePath } from ${mod('oauth/store.ts')};
import { codexOwnerMirrorAuthPath } from ${mod('oauth/codex-owner-mirror.ts')};
import { readCodexOwnerMirrorForRun } from ${mod('oauth/codex.ts')};
import { isCodexUnauthorized } from ${mod('oauth/codex-account-health.ts')};
import { withFakeFetchDevice } from ${mod('ux-sim/fake-fetch.ts')};

const source = ${JSON.stringify(source)};
const home = process.env.HOME;
if (!home) throw new Error('missing-home');
const configDir = join(home, 'config');
setElanousConfigDir(configDir);
setUserConfigOverlay((config) => ({
  ...config,
  llm: { ...config.llm, codexTokenOwnerHost: 'owner-host', codexAccountRotation: false },
  hq: { ...config.hq, hostName: 'other-host' },
}));

const names = ['config-dir', 'default-root', 'mirror'];
const pairs = {
  'config-dir': { access: 'fixture-access-cfg', refresh: 'fixture-refresh-cfg' },
  'default-root': { access: 'fixture-access-def', refresh: 'fixture-refresh-def' },
  mirror: { access: 'fixture-access-mir', refresh: '' },
};
const third = { access: 'fixture-access-third', refresh: 'fixture-refresh-third' };
const thirdKey = 'openai-codex:third';
const primaryKey = 'openai-codex:team';

function primaryFresh(kind) {
  if (kind === 'mirror') return true;
  if (kind === 'config-dir') return source === 'config-dir';
  return source !== 'mirror';
}
function healthCredential(kind) {
  return kind === 'mirror' ? pairs[kind].access : pairs[kind].refresh;
}
function providerRecord(kind, fresh) {
  const pair = pairs[kind];
  const expiresAt = fresh ? Date.now() + 3_600_000 : Date.now() - 3_600_000;
  const tokens = kind === 'mirror'
    ? { accessToken: pair.access, refreshToken: '', refresh_token: '', expiresAt }
    : { accessToken: pair.access, refreshToken: pair.refresh, expiresAt };
  return {
    authMode: 'chatgpt',
    tokens,
    lastRefresh: 'fixture-stamp',
    ...(kind === 'default-root' ? { accountUuid: 'acct-1', chatGPT: { accountId: 'acct-1' } } : {}),
  };
}
function healthPath(storePath, storeKey, credential) {
  const key = createHash('sha256').update(storeKey).digest('hex');
  const fingerprint = createHash('sha256').update(credential).digest('hex');
  return join(dirname(storePath), 'codex-account-health', key + '-' + fingerprint + '.json');
}
function plantHealth(storePath, storeKey, credential) {
  const path = healthPath(storePath, storeKey, credential);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const fingerprint = createHash('sha256').update(credential).digest('hex');
  writeFileSync(path, JSON.stringify({ fingerprint, at: 1 }), { mode: 0o600 });
  return path;
}

const paths = {
  'config-dir': authStorePath(),
  'default-root': join(home, '.elanous', 'auth.json'),
  mirror: codexOwnerMirrorAuthPath(),
};
assert.equal(new Set(Object.values(paths)).size, 3);

const healthPaths = {};
for (const name of names) {
  const path = paths[name];
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({
    version: 1,
    providers: {
      [primaryKey]: providerRecord(name, primaryFresh(name)),
      [thirdKey]: {
        authMode: 'chatgpt',
        tokens: { accessToken: third.access, refreshToken: third.refresh, expiresAt: Date.now() + 3_600_000 },
        lastRefresh: 'fixture-stamp',
        accountUuid: 'acct-3',
        chatGPT: { accountId: 'acct-3' },
      },
    },
  }), { mode: 0o600 });
  healthPaths[name] = {
    primary: plantHealth(path, primaryKey, healthCredential(name)),
    third: plantHealth(path, thirdKey, third.refresh),
  };
}

const selectedPath = paths[source];
if (source === 'mirror') {
  const explicit = readCodexOwnerMirrorForRun(selectedPath);
  assert.equal(explicit.storePath, selectedPath);
  assert.equal(explicit.storeKey, primaryKey);
}
const chosen = readCodexOwnerMirrorForRun();
assert.equal(chosen.storePath, selectedPath);
assert.equal(chosen.storeKey, primaryKey);

const watched = [];
for (const name of names) watched.push(paths[name], healthPaths[name].primary, healthPaths[name].third);
const before = new Map(watched.map((path) => [path, readFileSync(path)]));
const beforeDirs = new Map(names.map((name) => [
  name, readdirSync(dirname(healthPaths[name].primary)).sort().join('\\n'),
]));

const provider = getProviderForConfig({ llm: { provider: 'openai-codex', model: catalogRouteModelId('terra') } });
assert.ok(provider.streamChat);
let sawStatus = false;
await withFakeFetchDevice([{
  url: 'https://chatgpt.com/backend-api/wham/usage',
  method: 'GET',
  response: () => Response.json({ rate_limit: { primary_window: { used_percent: 10 } } }),
}, {
  url: 'https://chatgpt.com/backend-api/codex/responses',
  method: 'POST',
  response: () => new Response('unauthorized', { status: 401 }),
}], async () => {
  try {
    for await (const _ of provider.streamChat([{ role: 'user', content: 'probe' }])) { /* drain */ }
  } catch (error) {
    const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
    if (status === 401) sawStatus = true;
  }
});
assert.equal(sawStatus, true);

const selectedHealth = healthPaths[source].primary;
const changed = [];
for (const [path, bytes] of before) {
  if (!readFileSync(path).equals(bytes)) changed.push(path);
}
assert.deepEqual(changed, [selectedHealth]);
for (const name of names) {
  const now = readdirSync(dirname(healthPaths[name].primary)).sort().join('\\n');
  assert.equal(now, beforeDirs.get(name));
}
const beforeHealth = JSON.parse(before.get(selectedHealth).toString('utf8'));
const afterHealth = JSON.parse(readFileSync(selectedHealth, 'utf8'));
assert.equal(afterHealth.fingerprint, beforeHealth.fingerprint);
assert.equal(typeof afterHealth.at, 'number');
assert.notEqual(afterHealth.at, beforeHealth.at);

const selectedCredential = healthCredential(source);
for (const name of names) {
  const marked = isCodexUnauthorized(paths[name], primaryKey, selectedCredential, paths[name]);
  assert.equal(marked, name === source);
  assert.equal(isCodexUnauthorized(paths[name], primaryKey, healthCredential(name), paths[name]), true);
  assert.equal(isCodexUnauthorized(paths[name], thirdKey, third.refresh, paths[name]), true);
}
process.stdout.write(JSON.stringify({ source, changedCount: changed.length, status: 401, storeKey: chosen.storeKey }));
`;
}

function runSource(ctx: SimWorldScenarioContext, source: StoreKind): void {
  const home = join(ctx.universeRoot, `case-${source}`);
  mkdirSync(home, { recursive: true });
  const result = Bun.spawnSync(['bun', '-e', isolatedScript(source)], {
    cwd: REPO_ROOT,
    env: childEnv(home),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const stderr = result.stderr.toString('utf8').trim();
  const stdout = result.stdout.toString('utf8').trim();
  assert.equal(result.exitCode, 0, `${source} failed (exit ${result.exitCode}): ${stderr || stdout}`);
  const parsed = JSON.parse(stdout) as { source: string; changedCount: number; status: number; storeKey: string };
  assert.deepEqual(parsed, { source, changedCount: 1, status: 401, storeKey: 'openai-codex:team' });
  ctx.recorder.event('codex-selected-store-401', parsed);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-3DA61F795D3F1C13A21A-PROOF',
    title: 'Remote shareable Codex mirror fake 401 marks only the selected store health file',
    async run(ctx) {
      for (const source of NAMES) {
        runSource(ctx, source);
      }
      ctx.recorder.event('simkit.metric', {
        tasks: NAMES.length,
        completed: NAMES.length,
        hints: 0,
        calls: NAMES.length,
        costUsd: 0,
        timeMs: 1,
      });
      return { ok: true };
    },
  },
];

import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectKey } from './ai-connect.js';
import { recordCodexTool } from './provider-tool-wiring.js';
import { liveKeyDeps } from '../cli/ai-connect-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { getSecretAsync, setSecretAsync } from '../nexus/config/secrets/index.js';
import { keyFromCacheOrEnv, refreshKeyFromCache } from '../config.js';
import { defaultStoreKey } from './subscription-sign-in.js';
import { TEST_USER_HOME_ENV, TEST_USER_HOME_PID_ENV } from '../instance/resolve.js';

test('replacement is scoped to its provider, and only a GLM key moves the GLM cache to the new key', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ai-replacement-'));
  const cache = join(root, 'cache');
  const bin = join(root, 'bin');
  mkdirSync(cache); mkdirSync(bin);
  const old = 'synthetic-old';
  const fresh = 'synthetic-new';
  const marker = join(root, 'codex-called');
  const login = join(root, 'codex-login');
  const cacheFile = join(cache, 'zai_api_key');
  // not-policy: the fake executable needs owner execute permission.
  writeFileSync(join(bin, 'codex'), `#!/bin/sh\nprintf called > "${marker}"\nprintf changed > "${login}"\n`, { mode: 0o700 });
  writeFileSync(login, 'existing login');
  const saved = { path: process.env.PATH, cache: process.env.ELANOUS_KEY_CACHE_DIR, keep: process.env.ELANOUS_KEEP_ENV_KEYS, zai: process.env.ZAI_API_KEY };
  setElanousConfigDir(join(root, 'config'));
  process.env.PATH = bin;
  process.env.ELANOUS_KEY_CACHE_DIR = cache;
  delete process.env.ELANOUS_KEEP_ENV_KEYS;
  delete process.env.ZAI_API_KEY;
  try {
    const ids = ['OPENAI_API_KEY', 'ZAI_API_KEY', 'ANTHROPIC_API_KEY'] as const;
    for (const id of ids) await setSecretAsync(id, old);
    writeFileSync(cacheFile, old);
    refreshKeyFromCache('ZAI_API_KEY');
    expect(keyFromCacheOrEnv('ZAI_API_KEY') === old).toBe(true);
    const messages: string[] = [];
    const deps = liveKeyDeps(line => messages.push(line), { interactive: false, wiring: { home: root, root: join(root, 'state'), env: {} } });
    deps.promptSecret = async () => fresh;
    deps.validate = async () => true;
    const beside = await connectKey(deps, undefined, 'glm', 'beside');
    expect(beside.ok).toBe(true);
    expect(readFileSync(cacheFile, 'utf8') === old).toBe(true);
    for (const [provider, id] of [['codex', ids[0]], ['claude', ids[2]], ['glm', ids[1]]] as const) {
      const result = await connectKey(deps, undefined, provider, id);
      expect(result.ok).toBe(true);
      expect((await getSecretAsync(id)) === fresh).toBe(true);
      if (provider === 'codex') {
        expect((await getSecretAsync(ids[1])) === old).toBe(true);
        expect((await getSecretAsync(ids[2])) === old).toBe(true);
      }
      if (provider === 'claude') expect((await getSecretAsync(ids[1])) === old).toBe(true);
      expect(existsSync(marker)).toBe(false);
      expect(readFileSync(login, 'utf8')).toBe('existing login');
      expect(readFileSync(cacheFile, 'utf8').trim() === (provider === 'glm' ? fresh : old)).toBe(true);
    }
    expect(keyFromCacheOrEnv('ZAI_API_KEY') === fresh).toBe(true); // the terminal goes on with the new key
    await setSecretAsync('ZAI_API_KEY_2', 'synthetic-other');
    deps.promptSecret = async () => 'synthetic-third';
    expect((await connectKey(deps, undefined, 'glm', 'ZAI_API_KEY_2')).ok).toBe(true);
    expect((await getSecretAsync('ZAI_API_KEY_2')) === 'synthetic-third').toBe(true);
    expect(keyFromCacheOrEnv('ZAI_API_KEY') === fresh).toBe(true); // the first key's cache is left as it was
    expect(messages.some(line => line.includes(old) || line.includes(fresh))).toBe(false);
  } finally {
    if (saved.path === undefined) delete process.env.PATH; else process.env.PATH = saved.path;
    if (saved.cache === undefined) delete process.env.ELANOUS_KEY_CACHE_DIR; else process.env.ELANOUS_KEY_CACHE_DIR = saved.cache;
    if (saved.keep === undefined) delete process.env.ELANOUS_KEEP_ENV_KEYS; else process.env.ELANOUS_KEEP_ENV_KEYS = saved.keep;
    if (saved.zai === undefined) delete process.env.ZAI_API_KEY; else process.env.ZAI_API_KEY = saved.zai;
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});


test('GLM replacement renews the reader cache in the pinned home and stops if it cannot', async () => {
  const root = mkdtempSync(join(tmpdir(), 'glm-cache-replacement-'));
  const cacheFile = join(root, '.cache', 'zai_api_key');
  const names = ['ELANOUS_KEY_CACHE_DIR', 'ELANOUS_KEEP_ENV_KEYS', 'ZAI_API_KEY', TEST_USER_HOME_ENV, TEST_USER_HOME_PID_ENV] as const;
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  setElanousConfigDir(join(root, 'config'));
  delete process.env.ELANOUS_KEY_CACHE_DIR;
  delete process.env.ELANOUS_KEEP_ENV_KEYS;
  delete process.env.ZAI_API_KEY;
  process.env[TEST_USER_HOME_ENV] = root;
  process.env[TEST_USER_HOME_PID_ENV] = String(process.pid);
  try {
    await setSecretAsync('ZAI_API_KEY', 'old-glm');
    await defaultStoreKey('glm', 'old-glm');
    expect(readFileSync(cacheFile, 'utf8').trim()).toBe('old-glm');
    expect(keyFromCacheOrEnv('ZAI_API_KEY')).toBe('old-glm');
    const messages: string[] = [];
    const deps = liveKeyDeps(line => messages.push(line), { interactive: false });
    deps.promptSecret = async () => 'new-glm';
    deps.validate = async () => true;
    rmSync(cacheFile);
    mkdirSync(cacheFile); // A directory cannot take the new key.
    const failed = await connectKey(deps, undefined, 'glm', 'ZAI_API_KEY');
    expect(failed.ok).toBe(false);
    expect(failed.reason).toContain('Could not update the GLM key cache');
    expect(await getSecretAsync('ZAI_API_KEY')).toBe('old-glm');
    expect(messages.some(line => line.includes('connected — saved'))).toBe(false);
    rmSync(cacheFile, { recursive: true });
    await defaultStoreKey('glm', 'old-glm');
    const result = await connectKey(deps, undefined, 'glm', 'ZAI_API_KEY');
    expect(result.ok).toBe(true);
    expect(await getSecretAsync('ZAI_API_KEY')).toBe('new-glm');
    expect(readFileSync(cacheFile, 'utf8').trim()).toBe('new-glm');
    expect(keyFromCacheOrEnv('ZAI_API_KEY')).toBe('new-glm');
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name];
    }
    refreshKeyFromCache('ZAI_API_KEY');
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('replacing the key Codex was connected with says so, and Codex keeps its sign-in', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codex-replacement-'));
  const wiring = { home: root, root: join(root, 'state'), env: {} };
  const auth = join(root, '.codex', 'auth.json');
  setElanousConfigDir(join(root, 'config'));
  try {
    mkdirSync(join(root, '.codex'));
    writeFileSync(auth, JSON.stringify({ OPENAI_API_KEY: 'old-openai' }));
    recordCodexTool('old-openai', wiring);
    await setSecretAsync('OPENAI_API_KEY', 'old-openai');
    await setSecretAsync('OPENAI_API_KEY_2', 'other-openai');
    const replace = async (id: string) => {
      const lines: string[] = [];
      const deps = liveKeyDeps(line => lines.push(line), { interactive: false, wiring });
      deps.promptSecret = async () => `new-for-${id}`;
      deps.validate = async () => true;
      expect((await connectKey(deps, undefined, 'codex', id)).ok).toBe(true);
      return lines.join('\n');
    };
    expect(await replace('OPENAI_API_KEY_2')).not.toContain('old key');
    expect(await replace('OPENAI_API_KEY')).toContain('OPENAI_API_KEY was replaced; the key in use is unknown. Codex CLI still uses the old key; to use the new one there: eln ai tool codex off, then eln ai tool codex on.');
    expect(JSON.parse(readFileSync(auth, 'utf8'))).toEqual({ OPENAI_API_KEY: 'old-openai' });
  } finally {
    resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

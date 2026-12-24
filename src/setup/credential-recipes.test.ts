import { afterEach, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerSetupCommand } from '../cli/setup-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import {
  currentBackendId, getSecretAsync, registerBackend, resetBackendRegistry, setSecretAsync, useBackend,
  type SecretBackend,
} from '../nexus/config/secrets/index.js';
import {
  CREDENTIAL_RECIPE_SECRET_IDS, credentialSetupRecipes, runCredentialSetupRecipe, writeCredentialSetupRecipes,
} from './credential-recipes.js';

const roots: string[] = [];
const priorDir = getElanousConfigDirOverride();
const priorBackend = currentBackendId();

afterEach(() => {
  if (priorDir) setElanousConfigDir(priorDir);
  else resetElanousConfigDir();
  resetBackendRegistry();
  useBackend(priorBackend);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function userRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'cred-recipes-'));
  roots.push(root);
  setElanousConfigDir(root);
  useBackend('file');
  return root;
}

test('four credential setup recipes store each service value only in the user config directory', async () => {
  const root = userRoot();
  const repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  const values = {
    grok: 'grok-user-value',
    tailscale: 'tailscale-user-value',
    github: 'github-user-value',
    codex: 'codex-user-value',
  } as const;

  const recipes = credentialSetupRecipes();
  expect(recipes.map((recipe) => recipe.service)).toEqual(['grok', 'tailscale', 'github', 'codex']);
  const file = writeCredentialSetupRecipes(root);
  expect(file.startsWith(root)).toBe(true);
  expect(readFileSync(file, 'utf8')).not.toContain('user-value');

  const receipts = [];
  for (const service of ['grok', 'tailscale', 'github', 'codex'] as const) {
    receipts.push(await runCredentialSetupRecipe(service, values[service]));
    expect(await getSecretAsync(CREDENTIAL_RECIPE_SECRET_IDS[service])).toBe(values[service]);
  }
  expect(receipts).toEqual([
    { ok: true, service: 'grok', secretId: 'service:grok', stored: true },
    { ok: true, service: 'tailscale', secretId: 'service:tailscale', stored: true },
    { ok: true, service: 'github', secretId: 'service:github', stored: true },
    { ok: true, service: 'codex', secretId: 'service:codex', stored: true },
  ]);

  const secrets = readFileSync(join(root, 'secrets.json'), 'utf8');
  for (const value of Object.values(values)) expect(secrets).toContain(value);
  const tracked = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' });
  expect(tracked).toBe('');
  const repoTree = execFileSync('git', ['-C', repo, 'status', '--porcelain'], { encoding: 'utf8' });
  expect(repoTree).toBe('');
  expect(JSON.stringify(receipts)).not.toContain('user-value');
});

test('an unknown service and an empty value are refused before any write', async () => {
  const root = userRoot();
  await expect(runCredentialSetupRecipe('linear', 'linear-user-value')).rejects.toThrow('ELANOUS_CREDENTIAL_RECIPE_UNKNOWN');
  await expect(runCredentialSetupRecipe('grok', '  ')).rejects.toThrow('ELANOUS_CREDENTIAL_RECIPE_VALUE_INVALID');
  expect(await getSecretAsync('service:grok')).toBeUndefined();
  expect(await getSecretAsync('service:linear')).toBeUndefined();
  void root;
});

function registerMemoryGcpBackend(): Map<string, string> {
  const store = new Map<string, string>();
  const backend: SecretBackend = {
    id: 'gcp',
    get: async (id) => store.get(id),
    set: async (id, value) => { store.set(id, value); },
    delete: async (id) => store.delete(id),
    list: async () => [...store.keys()],
    isAvailable: async () => ({ ok: true }),
  };
  registerBackend(backend);
  useBackend('gcp');
  return store;
}

test('runCredentialSetupRecipe preserves the prior backend on success and write failure', async () => {
  const root = userRoot();
  const gcpStore = registerMemoryGcpBackend();
  expect(currentBackendId()).toBe('gcp');

  const receipt = await runCredentialSetupRecipe('grok', 'grok-preserve-value');
  expect(receipt).toEqual({ ok: true, service: 'grok', secretId: 'service:grok', stored: true });
  expect(currentBackendId()).toBe('gcp');
  await setSecretAsync('follow:success', 'follow-success-value');
  expect(gcpStore.get('follow:success')).toBe('follow-success-value');
  expect(await getSecretAsync('follow:success')).toBe('follow-success-value');

  // Force a file-backend write failure by occupying secrets.json with a directory.
  const failRoot = mkdtempSync(join(tmpdir(), 'cred-recipes-fail-'));
  roots.push(failRoot);
  mkdirSync(join(failRoot, 'secrets.json'));
  setElanousConfigDir(failRoot);
  await expect(runCredentialSetupRecipe('github', 'github-fail-value')).rejects.toThrow();
  expect(currentBackendId()).toBe('gcp');
  await setSecretAsync('follow:failure', 'follow-failure-value');
  expect(gcpStore.get('follow:failure')).toBe('follow-failure-value');
  expect(await getSecretAsync('follow:failure')).toBe('follow-failure-value');
  void root;
});

test('setup credential-recipes CLI wires recipe generation and all four service runs', async () => {
  const root = userRoot();
  const values = {
    grok: 'cli-grok-value',
    tailscale: 'cli-tailscale-value',
    github: 'cli-github-value',
    codex: 'cli-codex-value',
  } as const;
  for (const service of ['grok', 'tailscale', 'github', 'codex'] as const) {
    const out: string[] = [];
    const exits: number[] = [];
    const program = new Command();
    registerSetupCommand(program, {
      isStdinTty: () => true,
      promptSecret: async () => values[service],
      out: { log: (line) => out.push(line), error: (line) => out.push(line) },
      setExitCode: (code) => exits.push(code),
    });
    await program.parseAsync(['setup', 'credential-recipes', '--service', service, '--json'], { from: 'user' });
    expect(exits).toEqual([0]);
    expect(out.join('\n')).not.toContain(values[service]);
    expect(await getSecretAsync(CREDENTIAL_RECIPE_SECRET_IDS[service])).toBe(values[service]);
  }
  const recipeFile = readFileSync(join(root, 'recipes', 'credentials', 'services.json'), 'utf8');
  expect(recipeFile).toContain('credential-setup-recipes@1');
  for (const value of Object.values(values)) expect(recipeFile).not.toContain(value);
});

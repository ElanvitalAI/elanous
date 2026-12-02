import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { probeKey, resolveJevAccess, TYPESAFE_CREDENTIAL_SLOT_ID } from '../decide/jev.js';
import {
  getSecretAsync,
  listCredentialSlotsAsync,
  listDeclaredCredentialSlots,
  useBackend,
} from '../nexus/config/secrets/index.js';
import { decryptSecretBundle } from '../nexus/config/secrets/transfer.js';
import { registerSecretCommands, type SecretCliDeps } from './secret-cli.js';

const PASSPHRASE = 'synthetic-typesafe-bundle-passphrase';
const SYNTHETIC_KEY = 'synthetic-typesafe-demo-value-12345';

describe('CRED-TYPESAFE-SLOT', () => {
  let root: string;
  let sourceDir: string;
  let targetDir: string;
  const savedEnv = { HOME: process.env.HOME, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cred-typesafe-slot-'));
    sourceDir = join(root, 'source-config');
    targetDir = join(root, 'target-config');
    process.env.HOME = join(root, 'home');
    process.env.ELANOUS_STATE_DIR = join(root, 'state');
    useBackend('file');
  });

  afterEach(() => {
    resetElanousConfigDir();
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  function harness(extra: SecretCliDeps = {}) {
    const output: string[] = [];
    const errors: string[] = [];
    const exitCodes: number[] = [];
    const program = new Command();
    program.exitOverride();
    registerSecretCommands(program, {
      isInteractive: () => true,
      isStdoutTTY: () => false,
      promptSecret: async () => PASSPHRASE,
      initializeBackend: () => { useBackend('file'); },
      storageBackend: () => 'file',
      output: { log: (line) => output.push(line), error: (line) => errors.push(line) },
      setExitCode: (code) => exitCodes.push(code),
      ...extra,
    });
    const run = (...args: string[]) => program.parseAsync(['node', 'eln', ...args]);
    return { run, output, errors, exitCodes };
  }

  test('secret set on undeclared cred: slot fails explicitly with cred declare hint instead of swallowing error', async () => {
    setElanousConfigDir(sourceDir);
    const cli = harness({
      readValueFd: async () => `${SYNTHETIC_KEY}\n`,
      isTerminalFd: () => false,
    });

    await cli.run('secret', 'set', TYPESAFE_CREDENTIAL_SLOT_ID, '--stdin');

    expect(cli.exitCodes).toEqual([1]);
    expect(cli.errors.join('\n')).toContain('undeclared credential slot');
    expect(cli.errors.join('\n')).toContain('eln cred declare');
    expect(cli.errors.join('\n')).not.toContain('secret could not be stored');
    expect(await getSecretAsync(TYPESAFE_CREDENTIAL_SLOT_ID)).toBeUndefined();
  });

  test('eln cred declare reserves typesafe slot, unlocks secret set, inventory, and encrypted bundle transfer', async () => {
    setElanousConfigDir(sourceDir);

    const declarer = harness();
    await declarer.run(
      'cred',
      'declare',
      TYPESAFE_CREDENTIAL_SLOT_ID,
      '--type',
      'static-key',
      '--env',
      'TYPESAFE_API_KEY',
      '--verify',
      'none',
      '--transfer',
      'encrypted-bundle',
    );
    expect(declarer.exitCodes).toEqual([0]);
    expect(declarer.output.join('\n')).toContain(`declared ${TYPESAFE_CREDENTIAL_SLOT_ID}`);
    expect(listDeclaredCredentialSlots()).toHaveLength(1);

    const setter = harness({
      readValueFd: async () => `${SYNTHETIC_KEY}\n`,
      isTerminalFd: () => false,
    });
    await setter.run('secret', 'set', TYPESAFE_CREDENTIAL_SLOT_ID, '--stdin');
    expect(setter.exitCodes).toEqual([0]);
    expect(await getSecretAsync(TYPESAFE_CREDENTIAL_SLOT_ID)).toBe(SYNTHETIC_KEY);

    const slotList = await listCredentialSlotsAsync();
    expect(slotList.find((row) => row.id === TYPESAFE_CREDENTIAL_SLOT_ID)).toMatchObject({
      service: 'typesafe',
      field: 'api_key',
      present: true,
    });

    const inv = harness({ environment: {} });
    await inv.run('cred', 'inventory', '--json');
    expect(inv.exitCodes).toEqual([0]);
    const parsedInv = JSON.parse(inv.output.join('\n')) as {
      credentials: Array<{ id: string; type: string; status: string; transfer: string; source: string[] }>;
    };
    expect(parsedInv.credentials.find((row) => row.id === TYPESAFE_CREDENTIAL_SLOT_ID)).toMatchObject({
      type: 'static-key',
      status: 'present',
      transfer: 'encrypted-bundle',
      source: [`eln-secret:${TYPESAFE_CREDENTIAL_SLOT_ID}`],
    });

    // Encrypted export → import transfers the declared static-key slot to a target config that also declares it.
    const bundlePath = join(root, 'typesafe.bundle');
    const exporter = harness();
    await exporter.run('cred', 'export', '--to', bundlePath);
    expect(exporter.exitCodes).toEqual([0]);
    const decrypted = await decryptSecretBundle(readFileSync(bundlePath, 'utf8'), PASSPHRASE);
    expect(decrypted.secrets[TYPESAFE_CREDENTIAL_SLOT_ID]).toBe(SYNTHETIC_KEY);

    setElanousConfigDir(targetDir);
    const targetDeclarer = harness();
    await targetDeclarer.run(
      'cred',
      'declare',
      TYPESAFE_CREDENTIAL_SLOT_ID,
      '--type',
      'static-key',
      '--env',
      'TYPESAFE_API_KEY',
      '--transfer',
      'encrypted-bundle',
    );
    expect(targetDeclarer.exitCodes).toEqual([0]);

    const importer = harness();
    await importer.run('cred', 'import', bundlePath);
    expect(importer.errors).toEqual([]);
    expect(importer.exitCodes).toEqual([0]);
    expect(await getSecretAsync(TYPESAFE_CREDENTIAL_SLOT_ID)).toBe(SYNTHETIC_KEY);
  });

  test('eln cred declare rejects rotating login slot patterns', async () => {
    setElanousConfigDir(sourceDir);
    const cli = harness();
    await cli.run(
      'cred',
      'declare',
      'cred:codex.api_key',
      '--type',
      'static-key',
      '--env',
      'CODEX_API_KEY',
    );
    expect(cli.exitCodes).toEqual([1]);
    expect(cli.errors.join('\n')).toContain('ROTATING_LOGIN_NOT_DECLARABLE');
    expect(listDeclaredCredentialSlots()).toHaveLength(0);
  });

  test('jev key resolution enforces env > eln-secret > cache precedence', () => {
    const cachePath = '/tmp/nonexistent-typesafe-cache';
    const readFile = (p: string) => (p === cachePath ? 'cache-key\n' : undefined);

    const fromEnv = resolveJevAccess({
      env: { TYPESAFE_API_KEY: 'env-key' },
      readSecret: () => 'secret-key',
      readFile,
      typesafeCachePath: cachePath,
    });
    expect(fromEnv.ok).toBe(true);
    if (fromEnv.ok) {
      expect(fromEnv.access.key).toBe('env-key');
      expect(fromEnv.access.keySource).toBe('env');
    }

    const fromSecret = resolveJevAccess({
      env: {},
      readSecret: () => 'secret-key',
      readFile,
      typesafeCachePath: cachePath,
    });
    expect(fromSecret.ok).toBe(true);
    if (fromSecret.ok) {
      expect(fromSecret.access.key).toBe('secret-key');
      expect(fromSecret.access.keySource).toBe('eln-secret');
    }

    const fromCache = resolveJevAccess({
      env: {},
      readSecret: () => undefined,
      readFile,
      typesafeCachePath: cachePath,
    });
    expect(fromCache.ok).toBe(true);
    if (fromCache.ok) {
      expect(fromCache.access.key).toBe('cache-key');
      expect(fromCache.access.keySource).toBe('cache');
    }

    expect(probeKey({ TYPESAFE_API_KEY: 'e' } as NodeJS.ProcessEnv, () => 'c', () => 's').source).toBe('env');
    expect(probeKey({} as NodeJS.ProcessEnv, () => 'c', () => 's').source).toBe('eln-secret');
    expect(probeKey({} as NodeJS.ProcessEnv, () => 'c', () => undefined).source).toBe('cache');
    expect(probeKey({} as NodeJS.ProcessEnv, () => undefined, () => undefined).source).toBe('none');
  });
});

import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource,
  resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { decryptSecretBundle, encryptSecretBundle, readRegisteredSecretMoveTarget } from './transfer.js';

const fakePassphrase = 'fake-transfer-passphrase';

test('encrypted secret bundle round-trips without containing fake key material', async () => {
  const secret = 'api-key-ELANOUS_CANARY_V1:exa/fake00001';
  const bundle = await encryptSecretBundle({ version: 1, secrets: { exa: secret } }, fakePassphrase);
  expect(bundle).not.toContain(secret);
  expect(bundle).toContain('aes-256-gcm');
  await expect(decryptSecretBundle(bundle, fakePassphrase)).resolves.toEqual({ version: 1, secrets: { exa: secret } });
});

test('wrong passphrases and modified ciphertext are rejected without plaintext diagnostics', async () => {
  const bundle = await encryptSecretBundle({ version: 1, secrets: { exa: 'fake-canary-value' } }, fakePassphrase);
  await expect(decryptSecretBundle(bundle, 'other-fake-passphrase')).rejects.toThrow('encrypted secret bundle could not be opened');
  const changed = JSON.parse(bundle) as { cipher: { ciphertext: string } };
  changed.cipher.ciphertext = `${changed.cipher.ciphertext.slice(0, -4)}AAAA`;
  await expect(decryptSecretBundle(JSON.stringify(changed), fakePassphrase)).rejects.toThrow('encrypted secret bundle could not be opened');
});

test('invalid ids, empty values, and weak passphrases cannot be exported', async () => {
  await expect(encryptSecretBundle({ version: 1, secrets: { '../bad': 'fake' } }, fakePassphrase)).rejects.toThrow('invalid secret bundle contents');
  await expect(encryptSecretBundle({ version: 1, secrets: { exa: '' } }, fakePassphrase)).rejects.toThrow('invalid secret bundle contents');
  await expect(encryptSecretBundle({ version: 1, secrets: { exa: 'fake' } }, 'short')).rejects.toThrow('passphrase must be at least 12 characters');
});

test('exports larger than the import limit are rejected before writing an unusable bundle', async () => {
  await expect(encryptSecretBundle({ version: 1, secrets: { exa: 'x'.repeat(6 * 1024 * 1024) } }, fakePassphrase))
    .rejects.toThrow('secret bundle exceeds the supported size');
});

test('registered move pins require a valid key and an owner-controlled registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'secret-move-registry-'));
  const previousDir = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  try {
    const path = join(root, 'secret-move-targets.yaml');
    const key = Buffer.alloc(32, 42);
    expect(readRegisteredSecretMoveTarget('receiver')).toBeUndefined();
    writeFileSync(path, 'machines: { receiver: { publicKey: invalid, keyVersion: 1 } }', { mode: 0o600 });
    expect(() => readRegisteredSecretMoveTarget('receiver')).toThrow();
    writeFileSync(path, `machines: { receiver: { publicKey: ${key.toString('base64')}, keyVersion: 1 } }`);
    expect(readRegisteredSecretMoveTarget('receiver')).toEqual({ publicKey: key, keyVersion: 1 });
    expect(readRegisteredSecretMoveTarget('constructor')).toBeUndefined();
    chmodSync(path, 0o662);
    expect(() => readRegisteredSecretMoveTarget('receiver')).toThrow('invalid secret move registry');
  } finally {
    if (previousDir === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousDir, previousSource);
    rmSync(root, { recursive: true, force: true });
  }
});

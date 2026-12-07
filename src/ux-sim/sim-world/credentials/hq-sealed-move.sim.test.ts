import { expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import sodium from 'libsodium-wrappers';
import { registerSealedMoveCommand, type SealedMoveCliDeps } from '../../../cli/credentials-migration-sealed-move.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { getSecretAsync, selectBackendFromConfig } from '../../../nexus/config/secrets/index.js';
import { createVaultStore, vaultEnvelopePath } from '../../../nexus/config/secrets/vault/store.js';

const sha256 = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

test('HQ signs off only allowed signing slots and records value-free reads', async () => {
  await sodium.ready;
  const root = mkdtempSync(join(tmpdir(), 'sim-hq-sealed-move-'));
  const key = randomBytes(32);
  const receiver = sodium.crypto_box_keypair();
  const host = 'synthetic-signing-runner';
  const ids = ['MAC_BUILD_KEYCHAIN_PW', 'MAC_NOTARY_CREDENTIALS'];
  const events: string[] = [];
  const logs: string[] = [];
  const vault = createVaultStore({
    vaultDir: join(root, 'hq-vault'),
    kek: { get: async () => key, getOrCreate: async () => ({ kek: key, created: false }) },
    writeAllowed: () => true,
    emit: (event) => events.push(JSON.stringify(event)),
  });
  let artifact = '';
  try {
    setElanousConfigDir(join(root, 'receiver'));
    for (const id of [...ids, 'exa']) {
      await vault.upsertMeta({ id, kind: 'static', provider: 'synthetic', ownerHost: 'synthetic-hq', allowedHosts: [host] });
      await vault.putValue(id, `synthetic-original-${id}`);
    }
    await vault.putValue(ids[0]!, 'synthetic-rotated-password');
    expect(readFileSync(vaultEnvelopePath(vault.vaultDir, ids[0]!), 'utf8')).not.toContain('synthetic-rotated-password');
    const run = async (machine: string, args: string[], overrides: SealedMoveCliDeps = {}) => {
      const program = new Command();
      let code: number | undefined;
      registerSealedMoveCommand(program.command('secret'), {
        isInteractive: () => true,
        hqVault: () => vault,
        initializeBackend: selectBackendFromConfig,
        readPublicKey: () => receiver.publicKey,
        readPrivateKey: () => receiver.privateKey,
        writeBundle: (_, serialized) => { artifact = serialized; },
        readBundle: () => artifact,
        confirm: async () => machine,
        output: { log: (line) => logs.push(line), error: (line) => logs.push(line) },
        setExitCode: (value) => { code = value; },
        ...overrides,
      });
      await program.parseAsync(['secret', 'move', '--to', machine, '--public-key', 'synthetic-public',
        '--key-version', '1', '--fingerprint', sha256(receiver.publicKey), ...args], { from: 'user' });
      return code;
    };
    const exportArgs = ['--out', 'synthetic-bundle', '--from-hq', '--only', ...ids];
    expect(await run('synthetic-other-runner', exportArgs)).toBe(1);
    expect(artifact).toBe('');
    expect(await run(host, exportArgs)).toBe(0);
    const digest = sha256(artifact);
    expect(await run(host, ['--in', 'synthetic-bundle', '--private-key', 'synthetic-private',
      '--approve-sha256', digest], { confirm: async () => digest })).toBe(0);
    expect(await getSecretAsync(ids[0]!)).toBe('synthetic-rotated-password');
    expect(await getSecretAsync(ids[1]!)).toBe(`synthetic-original-${ids[1]}`);
    expect(await getSecretAsync('exa')).toBeUndefined();
    expect(events.filter((event) => JSON.parse(event).event === 'meta.touch')
      .map((event) => JSON.parse(event).data.itemId)).toEqual(ids);
    expect(await vault.remove(ids[1]!)).toBe(true);
    expect(await run(host, exportArgs)).toBe(1);
    expect([artifact, ...events, ...logs].join('\n')).not.toMatch(/synthetic-(original|rotated)/);
  } finally {
    resetElanousConfigDir();
    key.fill(0);
    rmSync(root, { recursive: true, force: true });
  }
});

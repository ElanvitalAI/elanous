import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import sodium from 'libsodium-wrappers';
import { parse } from 'yaml';
import { registerSecretCommands } from '../../../cli/secret-cli.js';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource,
  resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { getSecretAsync, selectBackendFromConfig, setSecretAsync } from '../../../nexus/config/secrets/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'CRED-MOVE-SEALED';

export async function proveRegisteredSecretMove(root: string, record: (phase: string, log: string) => void): Promise<void> {
  const { proof: { machine, unknownMachine, keyVersion, sourceDir, targetDir, registryFile, bundleFile,
    privateFile, wrongPrivateFile, tamperedFile, publicFile, legacyFile } } = parse(readFileSync(
    new URL('../../worlds/packs/nexus/CRED-MOVE-SEALED.yaml', import.meta.url), 'utf8'));
  await sodium.ready;
  const receiver = sodium.crypto_box_keypair();
  const wrongReceiver = sodium.crypto_box_keypair();
  const value = 'synthetic-sealed-transfer-marker';
  const previousDir = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  try {
    const source = join(root, sourceDir);
    const target = join(root, targetDir);
    const artifact = join(root, bundleFile);
    const privateKey = join(target, privateFile);
    const wrongKey = join(target, wrongPrivateFile);
    const publicKey = Buffer.from(receiver.publicKey).toString('base64');
    for (const directory of [source, target]) {
      mkdirSync(directory);
      writeFileSync(join(directory, registryFile),
        `machines:\n  ${machine}:\n    keyVersion: ${keyVersion}\n    publicKey: ${publicKey}\n`, { mode: 0o600 });
    }
    const publicPath = join(source, publicFile);
    writeFileSync(publicPath, publicKey);
    const manualPin = ['--public-key', publicPath, '--fingerprint',
      createHash('sha256').update(receiver.publicKey).digest('hex'), '--key-version', String(keyVersion)];
    writeFileSync(privateKey, Buffer.from(receiver.privateKey).toString('base64'), { mode: 0o600 });
    writeFileSync(wrongKey, Buffer.from(wrongReceiver.privateKey).toString('base64'), { mode: 0o600 });

    const run = async (phase: string, confirmation: string, expectedExit: number, ...args: string[]) => {
      const logs: string[] = [];
      const exits: number[] = [];
      const program = new Command().exitOverride();
      registerSecretCommands(program, {
        isInteractive: () => true,
        promptSecret: async () => confirmation,
        output: { log: (line) => logs.push(line), error: (line) => logs.push(line) },
        setExitCode: (code) => exits.push(code),
      });
      await program.parseAsync(['secret', 'move', ...args], { from: 'user' });
      deepStrictEqual(exits, [expectedExit]);
      const log = logs.join('\n');
      ok(!log.includes(value));
      record(phase, log);
    };
    setElanousConfigDir(source);
    selectBackendFromConfig();
    await setSecretAsync('exa', value);
    await run('unregistered target refused', unknownMachine, 1, '--to', unknownMachine, '--out', artifact);
    await run('registered target cannot be overridden', machine, 1, '--to', machine, '--out', artifact,
      ...manualPin);
    await run('legacy manual pin exported', unknownMachine, 0, '--to', unknownMachine, '--out',
      join(root, legacyFile), ...manualPin);
    await run('source export', machine, 0, '--to', machine, '--out', artifact);
    const sealed = readFileSync(artifact, 'utf8');
    ok(!sealed.includes(value));
    equal(statSync(artifact).mode & 0o777, 0o600);

    setElanousConfigDir(target);
    const receive = (phase: string, path: string, key: string, serialized: string, expectedExit: number) => {
      const digest = createHash('sha256').update(serialized).digest('hex');
      return run(phase, digest, expectedExit, '--to', machine, '--in', path, '--private-key', key,
        '--approve-sha256', digest);
    };
    await receive('wrong private key refused', artifact, wrongKey, sealed, 1);
    const changed = JSON.parse(sealed);
    changed.ciphertext = (changed.ciphertext[0] === 'A' ? 'B' : 'A') + changed.ciphertext.slice(1);
    const tampered = JSON.stringify(changed);
    const tamperedPath = join(root, tamperedFile);
    writeFileSync(tamperedPath, tampered, { mode: 0o600 });
    await receive('tampered ciphertext refused', tamperedPath, privateKey, tampered, 1);
    ok((await getSecretAsync('exa')) === undefined, 'rejected imports left the destination empty');
    await receive('destination import', artifact, privateKey, sealed, 0);
    ok((await getSecretAsync('exa')) === value, 'destination received the synthetic credential');

  } finally {
    if (previousDir === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousDir, previousSource);
    selectBackendFromConfig();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Registered recipient sealed credential move',
  async run(ctx) {
    await proveRegisteredSecretMove(ctx.universeRoot, (phase, log) => {
      ctx.recorder.event('secret.move', { phase, log });
    });
    return { ok: true };
  },
}];

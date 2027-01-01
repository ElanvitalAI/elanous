import { readFileSync } from 'node:fs';
import type { Command } from 'commander';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { elanousConfigDir } from '../nexus/config/paths.js';
import { createSecretPrompt } from '../onboarding/secret-prompt.js';
import { makeSpareBackup, useSpareBackup } from '../device-door/spare.js';

interface SpareCliDeps {
  readonly call: (method: string, path: string) => Promise<{ readonly status: number; readonly body: Record<string, unknown> }>;
  readonly out: (line: string) => void;
  readonly fail: (line: string) => void;
}

export function registerDeviceSpareCommands(device: Command, deps: SpareCliDeps): void {
  const spare = device.command('spare').description('Encrypted backup for a spare computer');
  spare.command('make [file]').description('Make an encrypted device backup').action(async (file: string | undefined) => {
    try {
      const answer = await deps.call('GET', '');
      if (answer.status !== 200 || answer.body.state === 'not-offered' || typeof answer.body.state !== 'string') throw new Error('Device backup is not available here.');
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Use a private interactive terminal.');
      const prompt = createSecretPrompt();
      const passphrase = await prompt('Backup passphrase (12+ characters): ');
      const again = await prompt('Repeat backup passphrase: ');
      if (!passphrase || passphrase.length < 12 || passphrase !== again) throw new Error('Passphrases do not match or are too short.');
      const destination = file ?? 'device-spare.enc';
      await makeSpareBackup(elanousConfigDir(), effectiveInstanceRoot(), destination, passphrase);
      deps.out(`Encrypted device backup written to ${destination}.`);
    } catch (error) { deps.fail(error instanceof Error ? error.message : 'Device backup failed.'); }
  });
  spare.command('use <file>').description('Restore an encrypted device backup on this computer').action(async (file: string) => {
    try {
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Use a private interactive terminal.');
      const passphrase = await createSecretPrompt()('Backup passphrase: ');
      if (!passphrase) throw new Error('Backup passphrase is required.');
      await useSpareBackup(elanousConfigDir(), effectiveInstanceRoot(), readFileSync(file, 'utf8'), passphrase);
      deps.out(`Device backup restored from ${file}. Devices can reconnect with their existing keys.`);
    } catch (error) { deps.fail(error instanceof Error ? error.message : 'Device backup restore failed.'); }
  });
}

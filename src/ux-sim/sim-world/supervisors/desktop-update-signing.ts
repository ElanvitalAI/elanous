import { verify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import type { DesktopUpdateSigningReceipt } from '../../../secret/desktop-update-signing.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'UPDATE-SIGN-KEY-ED25519',
  title: 'Issue a vault key and verify a signed synthetic desktop update pointer',
  async run({ recorder }) {
    const home = mkdtempSync(join(tmpdir(), 'sim-desktop-update-key-'));
    const run = (...args: string[]) => simCli(['secret', ...args], {
      mode: 'spawn',
      stateRoot: home,
      env: { HOME: home },
      allowPaths: [['secret', 'desktop-update-key'], ['secret', 'list']],
      timeoutMs: 15_000,
    });
    try {
      const issuance = await run('desktop-update-key');
      if (issuance.exitCode !== 0) return { ok: false, diff: `Vault issuance exited with code ${issuance.exitCode}` };
      const receipt = JSON.parse(issuance.stdout) as DesktopUpdateSigningReceipt;
      const listing = await run('list');
      if (listing.exitCode !== 0 || !listing.stdout.includes(receipt.secretId)) {
        return { ok: false, diff: 'Issued key is missing from eln secret list' };
      }
      const replay = await run('desktop-update-key', '--existing', receipt.secretId);
      if (replay.exitCode !== 0 || replay.stdout !== issuance.stdout) {
        return { ok: false, diff: 'Stored key did not reproduce the receipt' };
      }
      const { channels, kid, published_at, v, signature } = receipt.manifest;
      const check = (version: string) => verify(
        null,
        Buffer.from(JSON.stringify({ channels: { dev: { version } }, kid, published_at, v })),
        receipt.publicKey,
        Buffer.from(signature, 'base64'),
      );
      if (!receipt.verified || !check(channels.dev.version) || check('99.0.0')) {
        return { ok: false, diff: 'Public key verification or tamper rejection failed' };
      }
      recorder.event('desktop-update-signing.verified', { ...receipt, syntheticVault: true });
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];

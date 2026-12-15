import { createHash } from 'node:crypto';
import { Command } from 'commander';
import sodium from 'libsodium-wrappers';
import { registerSealedMoveCommand } from '../../../cli/credentials-migration-sealed-move.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CRED-TYPED-SLOT-MOVE-PATH',
  title: 'Sealed move accepts legacy keys and rejects unsupported selections before reading values',
  async run(ctx) {
    await sodium.ready;
    const receiver = sodium.crypto_box_keypair();
    const fingerprint = createHash('sha256').update(receiver.publicKey).digest('hex');
    const machine = `synthetic-receiver-${ctx.seed}`;
    const value = `synthetic-secret-${ctx.seed}`;
    const cases = [
      { ids: ['exa'], written: true },
      { ids: ['cred:unknown.api_key'], written: false },
      { ids: ['cred:codex-login'], written: false },
      { ids: ['firecrawl', 'cred:firecrawl.api_key'], written: false },
    ];
    for (const { ids, written } of cases) {
      const program = new Command();
      const reads: string[] = [];
      const messages: string[] = [];
      let artifact: string | undefined;
      let exitCode: number | undefined;
      registerSealedMoveCommand(program.command('secret'), {
        initializeBackend: () => {},
        isInteractive: () => true,
        confirm: async () => machine,
        readPublicKey: () => receiver.publicKey,
        getSecret: async (id) => { reads.push(id); return value; },
        writeBundle: (_path, contents) => { artifact = contents; },
        output: { log: (message) => messages.push(message), error: (message) => messages.push(message) },
        setExitCode: (code) => { exitCode = code; },
      });
      await program.parseAsync(['secret', 'move', '--to', machine, '--out', ctx.universeRoot,
        '--public-key', ctx.universeRoot, '--fingerprint', fingerprint, '--key-version', '1', '--only', ...ids],
      { from: 'user' });
      ctx.recorder.event('secret.move.selection', { ids, reads, exitCode, written: artifact !== undefined });
      if (exitCode !== (written ? 0 : 1) || written !== (artifact !== undefined)
        || reads.join() !== (written ? ids.join() : '') || artifact?.includes(value)
        || messages.some((message) => message.includes(value))) {
        return { ok: false, reason: 'Unexpected sealed move outcome', diff: ids.join(', ') };
      }
    }
    return { ok: true };
  },
}];

import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECKLIST-SET-PROOF-COMMAND',
  title: 'Checklist set replaces both proof fields on an existing cell',
  async run(ctx) {
    if (!ctx.universeRoot) throw new Error('An isolated checklist root is required');
    const root = mkdtempSync(join(ctx.universeRoot, 'proof-'));
    const cli = (...args: string[]) => simCli(['release', 'checklist', ...args, '--version', '9.9.9'], {
      mode: 'spawn', stateRoot: root, allowPaths: [['release', 'checklist']], env: { ELANOUS_TRACK: 'OP' },
    });
    try {
      const add = await cli('add', 'PROOF', 'Original', '--kind', 'ops', '--proof-universe', 'sim', '--proof-command', 'eln sim run ops/OLD');
      if (add.exitCode !== 0) return simWorldFailure('Registration failed', add.stderr);
      const set = await cli('set', 'PROOF', '--proof-universe', 'test', '--proof-command', 'bun test src/new.test.ts');
      if (set.exitCode !== 0) return simWorldFailure('Proof update failed', set.stderr);
      for (const args of [['--proof-universe', 'sim'], ['--proof-command', 'bun test src/wrong.test.ts']]) {
        const partial = await cli('set', 'PROOF', ...args);
        ctx.recorder.event('checklist.partial', { args, exitCode: partial.exitCode });
        if (partial.exitCode !== 1 || !partial.stderr.includes('Provide both --proof-universe and --proof-command'))
          return simWorldFailure('Expected a missing proof option error', partial.stderr);
      }
      const list = await cli('list', '--json');
      if (list.exitCode !== 0) return simWorldFailure('Checklist read failed', list.stderr);
      const { items } = JSON.parse(list.stdout);
      const cell = items[0];
      ctx.recorder.event('checklist.proof', { count: items.length, proof: cell?.doneProof });
      if (items.length !== 1 || cell.id !== 'PROOF' || cell.title !== 'Original' ||
          cell.doneProof?.universe !== 'test' || cell.doneProof?.command !== 'bun test src/new.test.ts')
        return simWorldFailure('Expected the original cell with its replacement proof', JSON.stringify(items));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];

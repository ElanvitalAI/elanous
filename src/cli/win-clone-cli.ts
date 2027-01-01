import type { Command } from 'commander';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { runOneClone, recoverOneClone } from '../land-graph/one-clone.js';
import { prlRun, prlTarget, type PrlRun } from '../land-graph/win-scenario-prlctl-transport.js';

export function registerWinCloneCommand(win: Command, injected?: PrlRun) {
  const clone = win.command('clone').description('Run one job on a disposable linked clone');
  clone.command('run').requiredOption('--host <host>').requiredOption('--base <vm>').requiredOption('--snapshot <name>')
    .requiredOption('--script <path>').requiredOption('--output <dir>').option('--artifact <name>', 'Guest output filename (repeatable)', (x: string, a: string[]) => [...a, x], [])
    .action(async opts => {
      prlTarget({ prlHost: opts.host, prlVm: opts.base, prlSnapshot: opts.snapshot });
      mkdirSync(resolve(opts.output), { recursive: true, mode: 0o700 });
      console.log(JSON.stringify(await runOneClone({ ...opts, artifacts: opts.artifact }, { run: injected ?? prlRun(opts.host) })));
    });
  clone.command('recover').requiredOption('--host <host>').requiredOption('--journal <path>').action(opts => {
    prlTarget({ prlHost: opts.host, prlVm: 'valid', prlSnapshot: 'valid' });
    const journal = JSON.parse(require('node:fs').readFileSync(opts.journal, 'utf8'));
    if (journal.host !== opts.host) throw Error('Journal host mismatch');
    console.log(JSON.stringify(recoverOneClone(opts.journal, { run: injected ?? prlRun(opts.host) })));
  });
}

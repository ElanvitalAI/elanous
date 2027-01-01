import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { namedRatchetPassed, runNamedRatchet } from './GOAL-FU-MAIN-76A56810D4483EF52EC0-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-SHARED-RED-FA30E37E04FF9A1D7433BACC-PROOF';
const root = resolve(import.meta.dir, '../../../..');
const unrelated = 'src/instance/spawn-elanous.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The child launch bypass snapshot matches',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot, 'ratchet-pr-'));
    try {
      // The real test resolves its repository from import.meta.url. Give it an isolated
      // source tree, so it reads a PR change instead of a file outside the tested tree.
      for (const name of readdirSync(root)) {
        if (name === '.git') continue;
        if (name === 'src' || name === 'test') cpSync(join(root, name), join(work, name), { recursive: true });
        else symlinkSync(join(root, name), join(work, name));
      }
      const git = (...args: string[]) => {
        const r = spawnSync('git', args, { cwd: work, encoding: 'utf8', timeout: 120_000 });
        if (r.error || r.status !== 0) throw new Error(`git ${args[0]}: ${r.error ?? r.stderr}`);
        return r.stdout;
      };
      git('init', '-q');
      const file = join(work, unrelated);
      const original = readFileSync(file, 'utf8');
      const staged = `${original}\n// Unrelated staged PR change.\n`;
      const unstaged = `${staged}// Unrelated unstaged PR change.\n`;
      writeFileSync(file, staged);
      git('add', '--', unrelated);
      writeFileSync(file, unstaged);
      const result = runNamedRatchet(work);
      if (!namedRatchetPassed(result.status, result.output, result.error)) {
        return simWorldFailure(`exit=${result.status}; error=${result.error ?? 'none'}\n${result.output.slice(-4000)}`, 'The named launch bypass ratchet did not pass');
      }
      if (git('show', `:${unrelated}`) !== staged || readFileSync(file, 'utf8') !== unstaged) {
        return simWorldFailure('Staged or unstaged PR change was altered', 'Unrelated PR changes must remain intact');
      }
      ctx.recorder.event('spawn-bypass-ratchet', { test: 'test/rules-contract.test.ts', passes: 1, failures: 0, unrelated: 'staged and unstaged changes intact' });
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];

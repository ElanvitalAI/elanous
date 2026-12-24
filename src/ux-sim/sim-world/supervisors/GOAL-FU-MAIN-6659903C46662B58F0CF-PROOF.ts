import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/GOAL-FAIL-STRUCT-4B54396207C5F3197262-1136-PROOF';
const scene = 'GOAL-FU-MAIN-6659903C46662B58F0CF-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Real HEAL regression test and isolated fixture mutation',
  async run({ recorder }) {
    const check = spawnSync('bun', ['test', `${target}.test.ts`, '-t', '^single-volume HEAL incident lifecycle$'],
      { cwd: repo, encoding: 'utf8', timeout: 120_000 });
    const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
    if (check.error || check.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return simWorldFailure('reported test did not run green', `${check.error?.message ?? ''}\n${output}`);

    // Restore one omitted probe in a private copy of the real scenario; no shared worktree is modified.
    const original = readFileSync(join(repo, `${target}.ts`), 'utf8');
    const needle = "pty_spawn: 'ok'";
    if (original.split(needle).length !== 2) return simWorldFailure('mutation cannot be applied exactly once');
    const mutantRoot = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'fu-main-mutation-'));
    try {
      const src = join(mutantRoot, 'src');
      const supervisors = join(src, 'ux-sim/sim-world/supervisors');
      mkdirSync(supervisors, { recursive: true });
      symlinkSync(join(repo, 'src/kit'), join(src, 'kit'), 'dir');
      symlinkSync(join(repo, 'src/resource-ledger'), join(src, 'resource-ledger'), 'dir');
      const mutantFile = join(supervisors, 'mutant.ts');
      writeFileSync(mutantFile, original.replace(needle, "pty_spawn: 'missing'"));
      try {
        const mutant = await import(pathToFileURL(mutantFile).href);
        await mutant.proveDiskGap(join(mutantRoot, 'state'));
        return simWorldFailure('disabling the repaired probe unexpectedly stayed green');
      } catch (error) {
        const e = error as { code?: string; actual?: unknown; stack?: string };
        if (e.code !== 'ERR_ASSERTION' || !(JSON.stringify(e.actual) ?? '').includes('base') || !e.stack?.includes('mutant.ts'))
          return simWorldFailure('mutation failed for an unrelated reason', String(error));
        recorder.event('recovery-proof', { test: `${target}.test.ts`, pass: 1, fail: 0, mutation: 'missing pty_spawn', rejected: 'base' });
        return { ok: true };
      }
    } finally {
      rmSync(mutantRoot, { recursive: true, force: true });
    }
  },
}];

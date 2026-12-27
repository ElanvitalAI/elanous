import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds, type SimWorldRunOptions } from './kernel.js';

const runtimeRoot = resolve(import.meta.dir, '../../..');

/** Measure the scene files at a commit in an isolated local checkout, never the caller's checkout. */
export async function runSimWorldsAtHead(repo: string, head: string, options: SimWorldRunOptions) {
  // not-policy: a full SHA-1 commit identifier is required for the checkout.
  if (!/^[a-f0-9]{40}$/u.test(head)) throw new Error('A full commit head is required');
  const parent = mkdtempSync(join(tmpdir(), 'sim-head-'));
  const checkout = join(parent, 'checkout');
  const git = (args: string[], cwd?: string) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`); // not-policy: zero is the successful process exit code
    return result.stdout.trim();
  };
  try {
    git(['clone', '--quiet', '--no-checkout', '--shared', '--', resolve(repo), checkout]);
    git(['checkout', '--quiet', '--detach', head], checkout);
    if (git(['rev-parse', 'HEAD'], checkout) !== head) throw new Error('Checkout head does not match requested head');
    // Reuse the installed runtime dependencies; the measured source and scene stay in the checkout.
    const dependencies = join(runtimeRoot, 'node_modules');
    if (existsSync(dependencies)) symlinkSync(dependencies, join(checkout, 'node_modules'), 'dir');
    const summary = await runSimWorlds({ ...options, sourceRoot: checkout, packRoot: join(checkout, 'src/ux-sim/worlds') });
    if (summary.sourceHead !== head || git(['rev-parse', 'HEAD'], checkout) !== head)
      throw new Error('Measured source head does not match requested head');
    return summary;
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}

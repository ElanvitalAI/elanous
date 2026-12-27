// CLI-READS-ITS-OWN-VERSION: after an install, a child of a graph run of the old version runs the new `eln` and must read the new version's files.
// The real entry (bin/elanous.mjs) runs from two installed versions; the old one lacks the registry that ops-value show reads.
import { afterAll, describe, expect, test } from 'bun:test';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

const repo = resolve(import.meta.dir, '../..');
const top = realpathSync(mkdtempSync(join(tmpdir(), 'cli-own-version-')));
afterAll(() => rmSync(top, { recursive: true, force: true }));
const ADDED = 'graphs/policies/ops-values.yaml';

function linkDirectory(source: string, destination: string): void {
  symlinkSync(realpathSync(source), destination, process.platform === 'win32' ? 'junction' : 'dir');
}

function tree(root: string, lacks?: string): string {
  mkdirSync(join(root, 'bin'), { recursive: true });
  for (const file of ['bin/elanous.mjs', 'package.json']) copyFileSync(join(repo, file), join(root, file));
  for (const dir of ['src', 'node_modules']) linkDirectory(join(repo, dir), join(root, dir));
  cpSync(join(repo, 'graphs/policies'), join(root, 'graphs/policies'), { recursive: true });
  if (lacks) rmSync(join(root, lacks));
  return root;
}
const installed = (name: string) => join(top, 'versions', name, 'node_modules/elanous');
const run = async (root: string, stamped: string) => {
  const r = await simCli(['ops-value', 'show'], {
    mode: 'spawn', allowPaths: [['ops-value', 'show']], entrypoint: join(root, 'bin/elanous.mjs'), stateRoot: join(top, 'state'),
    cwd: top, env: { HOME: top, ELANOUS_RUNTIME_ROOT: stamped }, timeoutMs: 50_000,
  });
  if (r.exitCode !== 0 && /registry: ENOENT:.*ops-values\.yaml/.test(r.stdout)) return 'file missing';
  if (r.exitCode === 0) return r.stdout.includes('rail-on-landing.yaml#spacing_min') ? 'reads' : `no values: ${r.stdout.slice(0, 200)}`;
  return `exit ${r.exitCode}: stdout=${r.stdout.slice(-600)} stderr=${r.stderr.slice(-600)}`;
};

describe('CLI-READS-ITS-OWN-VERSION', () => {
  const oldRoot = tree(installed('0.0.1-old'), ADDED), newRoot = tree(installed('0.0.2-new'));

  test('the new CLI under a run of the old version reads its own files', async () => {
    expect(await run(oldRoot, oldRoot)).toBe('file missing'); // the file is one the CLI needs, and the old version has none
    expect(await run(newRoot, oldRoot)).toBe('reads');
  }, 60_000);

  test('the stamped root may come through the `current` link, or name a version that is gone', async () => {
    linkDirectory(join(top, 'versions/0.0.1-old'), join(top, 'current'));
    expect(await run(newRoot, join(top, 'current/node_modules/elanous'))).toBe('reads');
    expect(await run(newRoot, installed('0.0.0-gone'))).toBe('reads');
  }, 60_000);

  test('a root outside the installed versions stays', async () => {
    expect(await run(newRoot, tree(join(top, 'checkout'), ADDED))).toBe('file missing');
    expect(await run(newRoot, newRoot)).toBe('reads');
  }, 60_000);
});

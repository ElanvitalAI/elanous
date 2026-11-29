import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installPlugin } from '../../plugins/install/plugin-install.js';

/** Exercise the real install and isolate its ledger from the user's state. */
export async function withInstalledTestPlugin(source: string, run: (installed: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'graph-installed-fixture-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  try {
    process.env.ELANOUS_STATE_DIR = root;
    const installed = await installPlugin(source, { root, yes: true });
    await run(installed.path);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
}

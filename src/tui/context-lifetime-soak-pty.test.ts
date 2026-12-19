import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runNextSoak } from '../ux-sim/next-context-soak.js';

test('four synthetic hours in one Next TUI session stay within the Codex POST cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'context-lifetime-pty-'));
  try {
    const { report, diff } = await runNextSoak(root, process.env.ELANOUS_SOAK_MUTATION === '1');
    console.log(JSON.stringify(report));
    expect(diff).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 1_800_000);

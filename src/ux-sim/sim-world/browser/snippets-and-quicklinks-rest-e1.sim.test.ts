import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './snippets-and-quicklinks-rest-e1.js';

const runScene = (runDir: string, seed: number) => runSimWorldPackInProcess({
  world: 'browser',
  seed,
  engine: 'legacy',
  only: simWorldScenarios[0]!.id,
  runDir,
  packRoot: SIM_WORLD_PACK_ROOT,
  expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/browser/snippets-and-quicklinks-rest-e1.json'),
  expectBaseFile: null,
});

test('password shortcut scene stays green across repeated isolated runs', async () => {
  const firstDir = mkdtempSync(join(tmpdir(), 'snippets-quicklinks-first-'));
  const secondDir = mkdtempSync(join(tmpdir(), 'snippets-quicklinks-second-'));
  try {
    const first = await runScene(firstDir, 1);
    const second = await runScene(secondDir, 2);
    expect(first.rows.map(row => row.verdict)).toEqual(['pass']);
    expect(second.rows.map(row => row.verdict)).toEqual(['pass']);
  } finally {
    rmSync(firstDir, { recursive: true, force: true });
    rmSync(secondDir, { recursive: true, force: true });
  }
}, 30000);

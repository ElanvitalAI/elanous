import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('CODEX-CLI-BODY-ACCOUNT-HOME: the picked account reaches the codex CLI child as CODEX_HOME', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'codex-cli-body-account-home-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', only: 'CODEX-CLI-BODY-ACCOUNT-HOME', stateRoot, runId: 'codex-cli-body-account-home',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);

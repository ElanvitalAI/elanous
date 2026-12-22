import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('CHAIN-CUT-UX-SIM-WORLD-3 records a clean dependency audit and preserved call outcomes', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'github-remote-contract-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'github', seed: 1, engine: 'legacy', only: 'CHAIN-CUT-UX-SIM-WORLD-3',
      expectBaseFile: null, runId: 'remote-call-contract', stateRoot, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => row.verdict)).toEqual(['pass']);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('github.pregate.quota');
    expect(events).toContain('GITHUB_HOLD');
    expect(events).toContain('github.pregate.input');
    expect(events).toContain('INPUT_OR_TRANSPORT_RED');
    expect(events).toContain('CalledProcessError');
    expect(events).toContain('"worldPaths":[]');
    expect(events).toContain('"status":200');
    expect(events).toContain('"status":429');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('Git commit stdin scene records the refusal and both injected I/O faults', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'git-stdin-scene-'));
  const cell = 'ELN-GIT-COMMIT-STDIN';
  try {
    const result = await runSimWorlds({
      worldId: 'cli', only: cell, stateRoot, runId: 'git-stdin',
      engine: 'legacy', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => row.verdict)).toEqual(['pass']);
    const row = result.scenarios[0]!;
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim()
      .split('\n').map(line => JSON.parse(line));
    expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
      { data: { cell, synthetic: true, pass: true } },
    ]);
    expect(events.filter(event => event.kind === 'git.commit.result').map(event => [
      event.data.input, event.data.exitCode, event.data.before === event.data.after,
    ])).toEqual([
      ['piped-message', 1, true],
      ['unreadable-stdin', 1, true],
      ['message-write-failure', expect.any(Number), true],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);

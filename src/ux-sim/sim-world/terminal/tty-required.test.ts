import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('CLASSIC-DEL-LEAF-2-1 records terminal admission, refusal guidance, and helper retirement', async () => {
  const cell = 'CLASSIC-DEL-LEAF-2-1';
  const stateRoot = mkdtempSync(join(tmpdir(), 'terminal-tty-required-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'terminal', only: cell, stateRoot, runId: 'terminal-tty-required',
      engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'], ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line) as { kind: string; data: unknown });
      expect(events.filter(event => event.kind === 'terminal.tty-observed')).toEqual([
        { kind: 'terminal.tty-observed', data: { synthetic: true, input: 'interactive', decision: 'allow' } },
        { kind: 'terminal.tty-observed', data: { synthetic: true, input: 'pipe', decision: 'refuse' } },
        { kind: 'terminal.tty-observed', data: { synthetic: true, input: 'unknown', decision: 'refuse' } },
      ].map(event => expect.objectContaining(event)));
      expect(events.filter(event => event.kind === 'done-when')).toMatchObject([
        { data: { cell, synthetic: true, pass: true, retiredHelperPresent: false, refusalGuidance: true } },
      ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

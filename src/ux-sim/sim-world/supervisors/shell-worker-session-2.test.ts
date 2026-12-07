import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const cell = 'SHELL-WORKER-SESSION-2';

test('the background command keeps one shell worker and records exactly one completion', async () => {
  const root = mkdtempSync(join(tmpdir(), 'shell-worker-session-2-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: cell,
      stateRoot: root, runId: cell, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(({ scenario, engine, verdict }) => [scenario, engine, verdict])).toEqual([
      [cell, 'legacy', 'pass'],
      [cell, 'graph', 'pass'],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8')
        .trim().split('\n').map((line) => JSON.parse(line));
      expect(events.filter(({ kind }) => kind === cell)).toMatchObject([{
        data: {
          workers: [
            [{ id: 'shell-build-s1', kind: 'shell', actualState: 'working' }],
            [{ id: 'shell-build-s1', kind: 'shell', actualState: 'working' }],
            [{ id: 'shell-build-s1', kind: 'shell', actualState: 'done' }],
          ],
          stateTransitions: [{ workerId: 'shell-build-s1', transition: 'working->done' }],
        },
      }]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

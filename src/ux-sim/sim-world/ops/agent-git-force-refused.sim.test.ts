import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('AGENT-GIT-FORCE-REFUSED refuses all four force forms via real runGitCli wrapper', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'agent-git-force-refused-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops',
      only: 'AGENT-GIT-FORCE-REFUSED',
      stateRoot,
      runId: 'agent-git-force-refused',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([
      ['legacy', 'pass'],
      ['graph', 'pass'],
    ]);
    for (const row of summary.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(events.filter(e => e.kind === 'force.guard.matrix')).toMatchObject([{
        data: {
          cell: 'AGENT-GIT-FORCE-GUARD-1',
          allRefused: true,
          ledgerCount: 4,
          forms: [
            { label: '--force', rc: 1, refsUnchanged: true },
            { label: '-f', rc: 1, refsUnchanged: true },
            { label: '--force-with-lease', rc: 1, refsUnchanged: true },
            { label: '+refspec', rc: 1, refsUnchanged: true },
          ],
        },
      }]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

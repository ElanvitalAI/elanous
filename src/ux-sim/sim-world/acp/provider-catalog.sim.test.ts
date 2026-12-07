import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('records ACP provider catalog done-when evidence on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'acp-provider-catalog-'));
  const cell = 'ACP-PROVIDER-CATALOG';
  try {
    const result = await runSimWorlds({
      worldId: 'acp', only: cell, stateRoot, runId: 'provider-catalog', engine: 'both',
      seed: 1, expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line));
      expect(events.filter(event => event.kind.startsWith('provider-catalog.') || event.kind === 'done-when'))
        .toMatchObject([
          { kind: 'provider-catalog.opened', data: { providers: [
            { kind: 'native', installed: true }, { kind: 'acp', installed: false, added: false },
          ] } },
          { kind: 'provider-catalog.install-required', data: { guidance: true, refused: true, savedBeforeInstall: 0 } },
          { kind: 'provider-catalog.added', data: { available: true, registered: true } },
          { kind: 'provider-catalog.reopened', data: { registryUnavailable: true, survivesOutage: true } },
          { kind: 'done-when', data: { cell, synthetic: true, pass: true } },
        ]);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('registered host device protection scene executes and records parser results in both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'host-device-protect-world-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'machine-infra', only: 'HOST-DEVICE-PROTECT-ACTIVE', seed: 1,
      engine: 'both', expectBaseFile: null, runId: 'host-device-protect-test', stateRoot, isolate: 'inline',
    });
    expect(summary.scenarios.map(scenario => scenario.verdict)).toEqual(['pass', 'pass']);
    for (const scenario of summary.scenarios) {
      const events = readFileSync(join(scenario.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const data = events.find(event => event.kind === 'host-device-protect:results')?.data;
      expect(data).toMatchObject({
        before: null, start: { host: 'minih' }, during: { host: 'minih' },
        until: null, after: null, otherHost: null, empty: null, emptyRows: [],
      });
      expect(data.rows).toHaveLength(1);
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

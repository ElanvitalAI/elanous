import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('Guardian refreshes stale and missing HQ facts once per incident', async () => {
  const root = mkdtempSync(join(process.cwd(), '.guardian-freshness-'));
  try {
    const result = await runSimWorlds({
      worldId: 'guardian', only: 'GUARDIAN-HOST-FACTS-FRESHNESS', engine: 'graph', seed: 1,
      stateRoot: root, runId: 'guardian-freshness', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    const scene = result.scenarios[0]!;
    expect(scene).toMatchObject({ actual: 'pass', verdict: 'pass' });
    const events = readFileSync(join(scene.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(event => event.kind === 'guardian.pulse');
    expect(events[0].data.stale).toEqual([{ kind: 'facts-stale', host: 'sim-hq', ageMin: 30, lastFactsAt: '2026-12-20T01:30:00.000Z' }]);
    expect(events[2].data.stale).toEqual([{ kind: 'facts-stale', host: 'sim-hq', ageMin: 'Infinity', lastFactsAt: null }]);
    expect(events.map(({ data }) => [data.written, data.probes.length, data.cards.length])).toEqual([
      [1, 1, 1], [0, 1, 1], [0, 2, 2], // identical fresh measurements coalesce even on a new incident
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

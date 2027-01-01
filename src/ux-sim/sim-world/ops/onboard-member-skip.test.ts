import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('skip, cancel, session failures and existing sessions run on both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'onboard-member-skip-'));
  try {
    const result = await runSimWorlds({ worldId: 'ops', only: 'ONBOARD-MEMBER-SKIP', seed: 1,
      engine: 'both', stateRoot: root, runId: 'member-skip', isolate: 'inline',
      expectBaseFile: 'src/ux-sim/worlds/expect/ops/onboard-member-skip.json' });
    expect(result.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const journeys = events.filter(event => event.kind === 'onboarding.member').map(event => event.data);
      expect(journeys.map(journey => journey.name)).toEqual(['later', 'cancel', 'read', 'write', 'existing', 'concurrent', 'restart']);
      expect(journeys.slice(0, 2).map(journey => journey.writes)).toEqual([[], []]);
      expect(journeys[2].calls).toEqual([]);
      expect(journeys[3].writes).toEqual(['save:failed']);
      expect(journeys.slice(4).map(journey => journey.writes)).toEqual([['save:committed'], ['save:committed'], ['save:committed']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

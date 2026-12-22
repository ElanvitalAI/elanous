import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ops/fu-recovery-98f7731b2fc7d707f353-20.js';
import { runSimWorlds } from '../kernel.js';

test('fleet recovery scene spans two ticks of the same persisted state', async () => {
  const events: any[] = [];
  const ctx: any = { universeRoot: mkdtempSync(join(tmpdir(), 'review-recovery-test-')), recorder: { event: (_: string, event: unknown) => events.push(event) } };
  const outcome = await simWorldScenarios[0]!.run(ctx);
  expect(outcome.ok).toBe(true);
  expect(events[0].first.starts).toEqual([{ pr: 1, host: null }, { pr: 2, host: null }]);
  expect(events[0].first.failures).toBe(1);
  expect(events[0].second.starts).toEqual([{ pr: 1, host: null }, { pr: 2, host: null }, { pr: 3, host: 'body-a' }]);
  expect(events[0].second.failures).toBe(1);
});

 test('registered recovery scene passes in both test-universe engines', async () => {
  const result = await runSimWorlds({ worldId: 'ops', only: 'FU-RECOVERY-98F7731B2FC7D707F353-20', stateRoot: mkdtempSync(join(tmpdir(), 'review-recovery-world-')), runId: 'clear-fu-49335', engine: 'both', seed: 1, expectBaseFile: null, isolate: 'inline' });
  expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  for (const row of result.scenarios) {
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const evidence = events.find(event => event.kind === 'review-fleet-recovery');
    expect(evidence.data.first.failures).toBe(1);
    expect(evidence.data.second.failures).toBe(1);
    expect(evidence.data.second.starts).toEqual([{ pr: 1, host: null }, { pr: 2, host: null }, { pr: 3, host: 'body-a' }]);
  }
});

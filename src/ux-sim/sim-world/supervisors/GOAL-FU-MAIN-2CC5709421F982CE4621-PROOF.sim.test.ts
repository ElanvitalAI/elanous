import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('brain door recovery proof exercises test, retry and simulated open PR harvest', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-2cc-proof-'));
  try {
    const summary = await runSimWorlds({ worldId: 'supervisors', only: 'GOAL-FU-MAIN-2CC5709421F982CE4621-PROOF', stateRoot, runId: 'proof', engine: 'legacy', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(summary.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass']]);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events.filter(e => e.kind === 'recovery.test')).toMatchObject([{ data: { status: 0, pass: 7, error: null } }]);
    // One failed capsule is harvested and counted before the second placement.
    expect(events.filter(e => e.kind === 'recovery.retry')).toMatchObject([{ data: { host: 'second', files: ['src/llm/brain-relay/brain-door.sim.test.ts'] } }]);
    expect(events.filter(e => e.kind === 'recovery.retry')[0].data.attempts).toBe(1);
    expect(events.filter(e => e.kind === 'recovery.harvest')).toMatchObject([{ data: { status: 'done', pr: 49232, pregate: 'queued' } }]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 300_000);

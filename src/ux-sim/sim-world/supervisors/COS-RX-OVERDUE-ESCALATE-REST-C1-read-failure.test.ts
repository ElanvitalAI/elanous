import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the escalation scene retains the unreadable ledger check on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cos-read-failure-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both',
      only: 'COS-RX-OVERDUE-ESCALATE-REST-C1',
      expectBaseFile: null, runId: 'read-failure', stateRoot, isolate: 'inline',
    });
    expect(result.ok).toBe(true);
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    for (const row of result.scenarios) {
      const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const checks = events.filter(event => event.kind === 'cos.unanswered.read-failure');
      expect(checks).toHaveLength(1);
      expect(checks[0].data.unreadable).toContain('Unanswered requests could not be read');
    }
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);

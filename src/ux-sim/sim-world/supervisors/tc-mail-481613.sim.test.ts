import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { hasBothReceiptEngines, simWorldScenarios } from './tc-mail-481613.js';

describe('TC-MAIL-481613', () => {
  test('rejects duplicate or unknown receipt engines', () => {
    expect(hasBothReceiptEngines([{ engine: 'legacy' }, { engine: 'graph' }])).toBe(true);
    expect(hasBothReceiptEngines([{ engine: 'graph' }, { engine: 'legacy' }])).toBe(true);
    expect(hasBothReceiptEngines([{ engine: 'legacy' }, { engine: 'legacy' }])).toBe(false);
    expect(hasBothReceiptEngines([{ engine: 'graph' }, { engine: 'unknown' }])).toBe(false);
    expect(hasBothReceiptEngines([])).toBe(false);
  });
  test('exports the real target-head receipt scene', () => {
    expect(simWorldScenarios).toHaveLength(1);
    expect(simWorldScenarios[0]?.id).toBe('TC-MAIL-481613');
    expect(simWorldScenarios[0]?.title).toContain('five measured dual-engine receipts');
  });

  test('runs the historical receipt and judge through both engines', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tc-mail-481613-'));
    try {
      const result = await runSimWorlds({ worldId: 'supervisors', only: 'TC-MAIL-481613', seed: 1,
        engine: 'both', stateRoot: root, runId: 'tc-mail-481613-test', expectBaseFile: null, isolate: 'inline' });
      expect(result.ok).toBe(true);
      expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
        ['legacy', 'pass', null], ['graph', 'pass', null],
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 240000);
});

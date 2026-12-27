import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './agent-patterns-used-everywhere.js';

test('fleet/AGENT-PATTERNS-USED-EVERYWHERE at two seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'patterns-everywhere-'));
  try {
    for (const seed of [1, 7]) {
      const events: { name: string; data: Readonly<Record<string, unknown>> | undefined }[] = [];
      const recorder = createSimWorldRecorder({ dir: root, world: 'fleet', scenario: 'AGENT-PATTERNS-USED-EVERYWHERE', engine: 'legacy', seed });
      const result = await simWorldScenarios[0]!.run({
        seed, universeRoot: root, world: 'fleet', scenarioId: 'AGENT-PATTERNS-USED-EVERYWHERE', engine: 'legacy',
        random: () => 0, readProduct: () => { throw new Error('Unexpected product read'); },
        device: () => { throw new Error('Unexpected device'); },
        recorder: { ...recorder, event: (name, data) => { events.push({ name, data }); } },
      });
      expect(result.ok).toBe(true);
      expect(events.some(event => event.name === 'member-cancellation')).toBe(true);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './RAIL-LEFT-HOSTS.js';

test('RAIL-LEFT-HOSTS scene is green on 5 seeds', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const root = mkdtempSync(join(tmpdir(), 'rail-left-hosts-'));
    try {
      const out = await simWorldScenarios[0]!.run({
        world: 'supervisors',
        scenarioId: 'RAIL-LEFT-HOSTS',
        seed,
        engine: 'legacy',
        universeRoot: root,
        random: () => 0.5,
        device: () => { throw new Error('unused'); },
        recorder: { event: () => {} },
      } as never);
      expect(out).toEqual({ ok: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60_000);

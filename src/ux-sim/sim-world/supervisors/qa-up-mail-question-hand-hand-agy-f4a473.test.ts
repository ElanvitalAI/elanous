import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './qa-up-mail-question-hand-hand-agy-f4a473.js';

test('HAND→HAND-AGY: real routing, same-window ledger and isolated tree CLI across three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-up-mail-agy-'));
  try {
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const result = await simWorldScenarios[0]!.run({ engine: 'legacy', seed, universeRoot: root, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
      expect(result).toEqual({ ok: true });
      expect(events[0]).toMatchObject({ counts: [{ total: 5, noAnswer: 3 }, { total: 2, noAnswer: 0 }], rerouted: 3, matched: { exitCode: 0 }, unmatched: { exitCode: 0 } });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

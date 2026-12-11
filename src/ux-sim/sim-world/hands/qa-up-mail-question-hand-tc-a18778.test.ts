import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './qa-up-mail-question-hand-tc-a18778.js';

test('real routing, ledger and isolated tree CLI across three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-up-mail-'));
  try {
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const result = await simWorldScenarios[0]!.run({ engine: 'legacy', seed, universeRoot: root, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
      expect(result).toEqual({ ok: true });
      expect(events[0]).toMatchObject({ counts: [{ total: 3, noAnswer: 2 }, { total: 1, noAnswer: 0 }], rerouted: 2, cliExit: 0, count: { exitCode: 0, stdout: '1\n' } });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './terminals-split-simply-rest-u1-rest-e1.js';

test('both directional and existing terminal preservation scenarios run for two seeds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'terminal-e1-'));
  try {
    for (const seed of [17, 29]) {
      const events: string[] = [];
      const result = await simWorldScenarios[0]!.run({ seed, universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as never);
      expect(result).toEqual({ ok: true });
      expect(events).toContain('desktop.terminals.split-e1');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

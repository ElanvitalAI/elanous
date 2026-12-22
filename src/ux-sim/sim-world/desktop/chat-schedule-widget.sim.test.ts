import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('chat schedule tool → card model → confirm endpoint → isolated schedule registry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-schedule-sim-'));
  try {
    for (const id of ['chat-schedule-widget', 'chat-schedule-widget-edge']) {
      const result = await runSimWorlds({ worldId: 'desktop', only: id, seed: 1, engine: 'legacy', stateRoot: root, runId: id, expectBaseFile: null, isolate: 'inline' });
      if (result.scenarios.some(s => s.verdict !== 'pass')) throw new Error(JSON.stringify(result.scenarios));
      expect(result.scenarios.map(s => s.verdict)).toEqual(['pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

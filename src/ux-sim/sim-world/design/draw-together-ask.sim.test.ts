import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('SimKit design/DRAW-TOGETHER-ASK: a sentence draws into the open drawing of the chat', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-draw-together-'));
  try {
    const result = await runSimKit({ ref: 'design/DRAW-TOGETHER-ASK', seeds: [1], isolate: 'inline', isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.verdict).toBe('green');
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);

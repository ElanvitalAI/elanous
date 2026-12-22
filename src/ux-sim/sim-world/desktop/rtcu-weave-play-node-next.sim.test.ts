import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('RTCU-WEAVE-PLAY-NODE-NEXT: five real edge Plays yield 4/5 and one repair, for two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'rtcu-play-next-'));
  try {
    const result = await runSimKit({
      ref: 'desktop/RTCU-WEAVE-PLAY-NODE-NEXT', seeds: [1, 2], engine: 'graph', isolate: 'inline', parent,
      publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['RTCU-WEAVE-PLAY-NODE-NEXT']);
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 120_000);

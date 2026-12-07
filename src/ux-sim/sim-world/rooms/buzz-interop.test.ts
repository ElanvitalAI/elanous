import { expect, test } from 'bun:test';
import { runSimWorlds } from '../kernel.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('ROOMS-INTEROP-SPIKE: an invited Elan receives an ACP turn from a Buzz mention', async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), 'rooms-interop-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'rooms', seed: 1, engine: 'legacy', only: 'ROOMS-INTEROP-SPIKE',
      stateRoot, isolate: 'inline', expectBaseFile: null, runId: 'buzz-interop',
    });
    expect(summary.scenarios).toEqual([expect.objectContaining({ verdict: 'pass', diffFirstLine: null })]);
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
});

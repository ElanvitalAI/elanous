import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const only of ['SUBAGENT-ASKED-BRAIN-L0', 'SUBAGENT-ASKED-BRAIN-L2B']) test(`${only} passes in both SimKit engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'asked-brain-'));
  const previousHead = process.env.ELANOUS_UNIVERSE_HEAD_SHA;
  const previousPatch = process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  process.env.ELANOUS_UNIVERSE_HEAD_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only, stateRoot, runId: 'asked-brain', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally {
    if (previousHead === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA; else process.env.ELANOUS_UNIVERSE_HEAD_SHA = previousHead;
    if (previousPatch === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH; else process.env.ELANOUS_UNIVERSE_PATCH_HASH = previousPatch;
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 60_000);

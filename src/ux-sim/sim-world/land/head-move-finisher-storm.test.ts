import { test } from 'bun:test';
import { stormScene } from './head-move-finisher-storm.js';
for (const scene of ['PROOF', 'EDGE-SWAP', 'EDGE-STALE'] as const)
  test(`HEAD-MOVE-FINISHER-STORM ${scene}`, () => stormScene(scene), 60_000);

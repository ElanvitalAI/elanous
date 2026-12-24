import { test } from 'bun:test';
import { leavingScenes } from '../ux-sim/sim-world/ops/spot-leaving-goes.js';
for (const [name, scene] of Object.entries(leavingScenes)) test(name, scene, 60_000);

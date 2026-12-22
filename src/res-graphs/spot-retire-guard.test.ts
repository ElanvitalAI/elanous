import { test } from 'bun:test';
import { retireScenes } from '../ux-sim/sim-world/ops/spot-retire-keeps-work.js';

for (const [name, scene] of Object.entries(retireScenes)) test(name, scene, 60_000);

import { test } from 'bun:test';
import { cases } from './SPOT-LEAVES-WITHOUT-DOWNLOADS.js';

for (const [name, scene] of Object.entries(cases)) test(name, scene, 60_000);

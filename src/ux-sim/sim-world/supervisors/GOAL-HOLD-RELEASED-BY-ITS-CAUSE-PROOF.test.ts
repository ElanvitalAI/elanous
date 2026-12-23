import { test } from 'bun:test';
import { holdScenes } from './GOAL-HOLD-RELEASED-BY-ITS-CAUSE-PROOF.js';

for (const [name, scene] of Object.entries(holdScenes)) test(name, scene);

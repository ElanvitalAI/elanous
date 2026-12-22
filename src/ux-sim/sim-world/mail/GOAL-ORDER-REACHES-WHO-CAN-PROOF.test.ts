import { test } from 'bun:test';
import { orderScene } from './GOAL-ORDER-REACHES-WHO-CAN-PROOF.js';
for (const edge of ['refused', 'cell-open', 'cell-door-down', 'question'] as const) test(`order reaches who can: ${edge}`, () => orderScene(edge));

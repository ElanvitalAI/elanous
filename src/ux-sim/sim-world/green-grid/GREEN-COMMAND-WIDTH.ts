import assert from 'node:assert/strict';
import { widthStep } from '../../../kit/grid/green-steps.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

const steps = [
  { step: 1, chunks: 1, cells: 5, hqLoad: 70 },
  { step: 2, chunks: 1, cells: 20, hqLoad: 70 },
  { step: 3, chunks: 3, cells: 20, hqLoad: 70 },
  { step: 4, chunks: 8, cells: 20, hqLoad: 70 },
  { step: 5, chunks: 16, cells: 20, hqLoad: 70 },
];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-COMMAND-WIDTH', title: 'Width limits the canary without changing its book',
  async run() {
    try {
      assert.equal(widthStep(steps, 0, 5), null);
      assert.equal(widthStep(steps, 1, 5)?.step, 2);
      assert.equal(widthStep(steps, 3, 5)?.step, 3);
      assert.equal(widthStep(steps, 8, 3)?.step, 3);
      assert.equal(widthStep(steps, 16, 5)?.step, 5);
      assert.equal(widthStep(steps, -1, 5), null);
      assert.equal(widthStep(steps, 1.5, 5), null);
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'width', diff: saw(error) }; }
  },
}];

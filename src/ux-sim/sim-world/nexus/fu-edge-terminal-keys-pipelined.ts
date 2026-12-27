// Reuse the existing end-to-end terminal scene, including its shipped React input,
// delayed ACP bridge, remote shell, and single-batch timing control.
import { strict as assert } from 'node:assert';
import { simWorldScenarios as terminalScenes } from './terminal-keys-pipelined.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-TERMINAL-KEYS-PIPELINED',
  title: 'Shipped terminal typing reaches the remote shell in order',
  async run(ctx) {
    const scene = terminalScenes.find(item => item.id === 'TERMINAL-KEYS-PIPELINED');
    assert.ok(scene, 'the existing terminal scene must be registered');
    return scene.run(ctx);
  },
}];

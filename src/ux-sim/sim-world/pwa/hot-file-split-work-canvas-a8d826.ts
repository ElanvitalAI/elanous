import { canvasEvents, moveFocus } from '../../../../apps/pwa/src/lib/work-canvas.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-WORK-CANVAS-A8D826',
  title: 'Preserve Work canvas input outside board navigation and artifact resolution',
  async run() {
    const [column, row] = moveFocus([2, 0, 1], [0, 1], 'Escape');
    if (column !== 0 || row !== 1) {
      return { ok: false, diff: 'An unrecognized key moved board focus' };
    }

    const completed = { type: 'node.done', node: 'draft' };
    const unresolved = { type: 'artifact.produced', artifact: { id: 'missing', url: 'missing', thumb: 'missing-thumb' } };
    const [done, artifact] = canvasEvents([completed, unresolved], [], '');
    if (done !== completed || JSON.stringify(artifact) !== JSON.stringify(unresolved)) {
      return { ok: false, diff: 'Canvas event rendering changed a non-artifact event or an unresolved reference' };
    }

    return { ok: true };
  },
}];

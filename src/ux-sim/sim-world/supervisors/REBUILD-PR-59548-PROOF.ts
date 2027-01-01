// PR #59548's behavior already landed in #61151. Run its real CellShell scene as the rebuild proof,
// including delayed and missing answers, retry, not-installed, the other terminal, and the resolved path.
import { simWorldScenarios as desktopScenes } from '../desktop/fu-terminal-launchers-agy-slow.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-59548-PROOF',
  title: 'The Antigravity terminal explains a slow launcher check and its boundaries',
  async run(ctx) {
    const scene = desktopScenes.find((s) => s.id === 'FU-TERMINAL-LAUNCHERS-AGY-SLOW');
    if (!scene) return simWorldFailure('Missing Antigravity launcher scene');
    return scene.run(ctx);
  },
}];

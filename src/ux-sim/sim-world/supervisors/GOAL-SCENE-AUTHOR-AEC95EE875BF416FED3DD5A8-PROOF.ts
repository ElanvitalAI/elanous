import { simWorldScenarios as desktopScenarios } from '../desktop/desktop-update-push-hint.js';
import type { SimWorldScenario } from '../types.js';

// Reuse the end-to-end desktop scene: it injects resume, online, timer and
// authenticated relay events into the real feature and relay entry points.
const desktop = desktopScenarios.find(scene => scene.id === 'DESKTOP-UPDATE-PUSH-HINT');
if (!desktop) throw new Error('Desktop update push hint scene is missing');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SCENE-AUTHOR-AEC95EE875BF416FED3DD5A8-PROOF',
  title: desktop.title,
  run: ctx => desktop.run(ctx),
}];

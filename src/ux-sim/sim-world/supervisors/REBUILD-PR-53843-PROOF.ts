// REBUILD-PR-53843-PROOF — replay the canvas chaos-drill timeline in the supervisors proof universe.
// The behavior under test remains the original PWA scene; this registration gives the rebuild contract
// its own synthetic supervisor scene without changing the source scene's boundaries.
import { simWorldScenarios as canvasScenarios } from '../pwa/weave-play-chaos-yard-canvas.js';
import type { SimWorldScenario } from '../types.js';

const canvasScene = canvasScenarios.find((scenario) => scenario.id === 'WEAVE-PLAY-CHAOS-YARD-CANVAS');
if (!canvasScene) throw new Error('WEAVE-PLAY-CHAOS-YARD-CANVAS proof scene is not registered');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...canvasScene,
  id: 'REBUILD-PR-53843-PROOF',
  title: 'Synthetic supervisor proof: chaos drill timeline on the canvas',
}];

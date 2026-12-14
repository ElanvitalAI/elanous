// Reuse the Design scene's real daemon handlers, desktop sinks and isolated fake devices.
import { runDesignProjectSourceOneScene } from '../design/design-project-source-one.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-PROJECT-SOURCE-ONE-1213',
  title: 'Design home and desktop writers share the active project',
  async run(ctx) {
    const result = await runDesignProjectSourceOneScene(ctx);
    return result.ok ? { ok: true } : { ok: false, reason: 'Design project sources disagree', diff: result.diff };
  },
}];

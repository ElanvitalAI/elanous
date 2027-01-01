import {
  matchesExpectedTheme,
  replayThemeApplied,
  simWorldScenarios as desktopScenarios,
} from '../desktop/design-theme-tokens.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-THEME-TOKENS-3-OPS',
    title: 'Register the theme-applied simulation scene',
    async run(ctx) {
      // The replay lives in the desktop world under its own id; this ops scene is named DESIGN-THEME-TOKENS-3-OPS.
      const desktopScene = desktopScenarios.find((scene) => scene.id === 'DESIGN-THEME-TOKENS-3');
      if (!desktopScene) return { ok: false, diff: 'Missing desktop theme replay scene' };

      const result = await desktopScene.run(ctx);
      if (!result.ok) return result;

      const mismatchedEvent = { theme: 'rose', scope: { kind: 'organization', id: 'team/a' } };
      const matched = matchesExpectedTheme(replayThemeApplied(mismatchedEvent));
      ctx.recorder.event('design.theme.comparison', { injected: mismatchedEvent, matched });
      return matched ? { ok: false, diff: 'The injected rose theme matched the expected nord-light theme' } : result;
    },
  },
];

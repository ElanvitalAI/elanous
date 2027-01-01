// CAUSE-ELSEWHERE-7269C8F0FA — Remove duplicate BotHomeModel and decouple callers
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as pwaBotsHomeScenarios } from '../pwa/bots-home-make-one.js';

const repoRoot = resolve(import.meta.dirname, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-7269C8F0FA',
    title: 'Remove duplicate BotHomeModel and decouple callers',
    async run(ctx) {
      ctx.recorder.event('product', { file: 'apps/pwa/src/app/bots/page.tsx', bytes: ctx.readProduct('apps/pwa/src/app/bots/page.tsx').length });
      // C1: apps/pwa/src/lib/bots-home.ts no longer exists / no longer contains the duplicate model.
      if (existsSync(join(repoRoot, 'apps/pwa/src/lib/bots-home.ts'))) {
        return simWorldFailure(
          'C1: apps/pwa/src/lib/bots-home.ts still exists with duplicate model',
          'duplicate model still present',
        );
      }
      ctx.recorder.event('check', { id: 'C1', duplicateModelPresent: false });

      // U1: existing test and scene callers work without depending on apps/pwa/src/lib/bots-home.ts.
      const testCaller = readFileSync(join(repoRoot, 'apps/pwa/src/lib/bots-home.test.ts'), 'utf8');
      if (testCaller.includes('./bots-home') || testCaller.includes('BotHomeModel')) {
        return simWorldFailure(
          'U1: apps/pwa/src/lib/bots-home.test.ts still depends on bots-home.ts',
          'test caller still depends on duplicate model',
        );
      }
      const sceneCaller = readFileSync(join(repoRoot, 'src/ux-sim/sim-world/pwa/bots-home-make-one.ts'), 'utf8');
      if (sceneCaller.includes('lib/bots-home') || sceneCaller.includes('BotHomeModel')) {
        return simWorldFailure(
          'U1: src/ux-sim/sim-world/pwa/bots-home-make-one.ts still depends on bots-home.ts',
          'scene caller still depends on duplicate model',
        );
      }
      const expectRow = readFileSync(join(repoRoot, 'src/ux-sim/worlds/expect/pwa/bots-home-make-one.json'), 'utf8');
      if (expectRow.includes('apps/pwa/src/lib/bots-home.ts')) {
        return simWorldFailure(
          'U1: src/ux-sim/worlds/expect/pwa/bots-home-make-one.json still lists apps/pwa/src/lib/bots-home.ts',
          'expect row still lists duplicate model',
        );
      }

      const realScene = pwaBotsHomeScenarios[0];
      if (!realScene) {
        return simWorldFailure('U1: BOTS-HOME-MAKE-ONE scenario missing', 'missing scene');
      }
      const sceneResult = await realScene.run(ctx);
      if (!sceneResult.ok) return sceneResult;
      ctx.recorder.event('check', { id: 'U1', scene: realScene.id, ok: true });

      // E1: real BotsPage stays intact without depending on bots-home.ts.
      const botsPage = ctx.readProduct('apps/pwa/src/app/bots/page.tsx');
      if (!botsPage.includes('export default function BotsPage') || botsPage.includes('bots-home')) {
        return simWorldFailure(
          'E1: apps/pwa/src/app/bots/page.tsx missing or unexpectedly coupled to bots-home',
          'BotsPage contract mismatch',
        );
      }
      ctx.recorder.event('check', { id: 'E1', botsPageIntact: true });

      return { ok: true };
    },
  },
];

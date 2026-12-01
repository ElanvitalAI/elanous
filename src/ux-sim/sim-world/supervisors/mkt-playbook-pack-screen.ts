import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { loadMarketScreenPack, MarketScreenRegistry } from '../../../domains/mkt-playbook-pack-screen.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_DIR = join(REPO, 'plugins/mkt-playbook-screen');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-MKT-PLAYBOOK-PACK-SCREEN',
    title: 'Pure-YAML market screen pack: @1 and @2 side-by-side install and els + PWA projection with 6 composites',
    async run(ctx) {
      const loaded = loadMarketScreenPack(PACK_DIR);
      const registry = new MarketScreenRegistry();
      registry.registerComposites(loaded.composites);
      for (const screen of loaded.screens) {
        registry.installScreen(screen);
      }

      const installedRefs = registry.listInstalledRefs();
      const elsV1 = registry.project('market-war-room@1', 'els');
      const pwaV1 = registry.project('market-war-room@1', 'pwa');
      const elsV2 = registry.project('market-war-room@2', 'els');
      const pwaV2 = registry.project('market-war-room@2', 'pwa');

      ctx.recorder.event('mkt.screen.pack', {
        seed: ctx.seed,
        auditOk: loaded.audit.ok,
        codeFileCount: loaded.audit.codeFiles.length,
        compositeCount: loaded.composites.length,
        installedRefs,
        elsV1Count: elsV1.mountedComponents.length,
        pwaV1Count: pwaV1.mountedComponents.length,
        elsV2Cols: elsV2.cols.length,
        pwaV2Cols: pwaV2.cols.length,
      });

      const ok = loaded.audit.ok
        && loaded.audit.codeFiles.length === 0
        && loaded.composites.length === 6
        && installedRefs.includes('market-war-room@1')
        && installedRefs.includes('market-war-room@2')
        && elsV1.mountedComponents.length === 6
        && pwaV1.mountedComponents.length === 6
        && elsV2.mountedComponents.length === 6
        && pwaV2.mountedComponents.length === 6
        && elsV1.cols.length === 2
        && elsV2.cols.length === 3;

      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: 'market screen pack failed zero-code audit, side-by-side @1/@2 install, or els/PWA projection',
            diff: JSON.stringify({
              auditOk: loaded.audit.ok,
              codeFiles: loaded.audit.codeFiles,
              installedRefs,
              compositeCount: loaded.composites.length,
            }),
          };
    },
  },
];

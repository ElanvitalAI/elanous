import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { loadMarketScreenPack, MarketScreenRegistry } from './mkt-playbook-pack-screen.js';

const REPO = resolve(import.meta.dir, '../..');
const PACK_DIR = join(REPO, 'plugins/mkt-playbook-screen');

describe('MKT-PLAYBOOK-PACK-SCREEN — pure-YAML screen pack (0 code), 6 composites, els/PWA & @1+@2 side-by-side', () => {
  test('audits plugins/mkt-playbook-screen with 0 code files, 6 composites, and renders on both els and PWA', () => {
    const loaded = loadMarketScreenPack(PACK_DIR);
    expect(loaded.audit.ok).toBe(true);
    expect(loaded.audit.pluginId).toBe('mkt-playbook-screen');
    expect(loaded.audit.codeFiles).toEqual([]);
    expect(loaded.audit.graphErrors).toEqual([]);
    expect(loaded.audit.manifestErrors).toEqual([]);
    expect(loaded.composites.length).toBe(6);

    const registry = new MarketScreenRegistry();
    registry.registerComposites(loaded.composites);
    for (const screen of loaded.screens) {
      registry.installScreen(screen);
    }

    // Both @1 and @2 coexist side-by-side without overwriting each other.
    expect(registry.listInstalledRefs()).toEqual([
      'market-war-room@1',
      'market-war-room@2',
    ]);

    const elsV1 = registry.project('market-war-room@1', 'els');
    const pwaV1 = registry.project('market-war-room@1', 'pwa');
    const elsV2 = registry.project('market-war-room@2', 'els');
    const pwaV2 = registry.project('market-war-room@2', 'pwa');

    expect(elsV1.mountedComponents.length).toBe(6);
    expect(pwaV1.mountedComponents.length).toBe(6);
    expect(elsV1.cols).toEqual([3, 5]);
    expect(elsV2.cols).toEqual([3, 4, 3]);
    expect(elsV1.zLayers).toEqual(['base', 'alert']);
    expect(elsV2.zLayers).toEqual(['base', 'investigate', 'alert']);

    expect(elsV1.mountedComponents.every((c) => c.renderedWidget.startsWith('els.'))).toBe(true);
    expect(pwaV1.mountedComponents.every((c) => c.renderedWidget.startsWith('Market'))).toBe(true);
    expect(pwaV2.mountedComponents.every((c) => c.renderedWidget.startsWith('Market'))).toBe(true);
    expect(elsV1.canonicalHash).not.toBe(elsV2.canonicalHash);
    expect(elsV1.canonicalHash).toBe(registry.project('market-war-room@1', 'els').canonicalHash);
  });
});

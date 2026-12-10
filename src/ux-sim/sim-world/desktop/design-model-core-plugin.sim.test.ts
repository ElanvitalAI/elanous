import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parsePluginManifest } from '../../../plugins/core/manifest.js';
import { runSimWorlds } from '../kernel.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');
const SHARD_YAML = join(PACK_ROOT, 'packs/desktop/design-model-core-plugin.yaml');
const SHARD_EXPECT = join(PACK_ROOT, 'expect/desktop/design-model-core-plugin.json');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('DESIGN-MODEL-CORE-3 plugin manifest contract', () => {
  test('plugins/elanous-design/plugin.json points desktopModule to apps/desktop/src/design/ and ships THIRD_PARTY_NOTICES.md', () => {
    const pluginDir = join(REPO, 'plugins', 'elanous-design');
    const raw = JSON.parse(readFileSync(join(pluginDir, 'plugin.json'), 'utf8')) as {
      extensions?: { 'ai.elanous'?: { desktopModule?: unknown; thirdPartyNotices?: unknown } };
    };
    const manifest = parsePluginManifest(raw);
    expect(manifest.id).toBe('elanous-design');
    expect(raw.extensions?.['ai.elanous']?.desktopModule).toBe('apps/desktop/src/design/');
    expect(existsSync(join(REPO, 'apps/desktop/src/design/design-model.ts'))).toBe(true);
    expect(raw.extensions?.['ai.elanous']?.thirdPartyNotices).toBe('THIRD_PARTY_NOTICES.md');
    expect(existsSync(join(pluginDir, 'THIRD_PARTY_NOTICES.md'))).toBe(true);
    expect(readFileSync(SHARD_YAML, 'utf8')).toContain('DESIGN-MODEL-CORE-PLUGIN');
    const exp = JSON.parse(readFileSync(SHARD_EXPECT, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['desktop/DESIGN-MODEL-CORE-PLUGIN']?.expect).toBe('green');
  });

  for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `GRAPH-SCHEDULER` (5-seed sim requirement)
    test(`desktop/DESIGN-MODEL-CORE-PLUGIN passes on seed ${seed}`, async () => {
      const stateRoot = mkdtempSync(join(tmpdir(), `sim-design-plugin-s${seed}-`));
      tempDirs.push(stateRoot);
      const result = await runSimWorlds({
        worldId: 'desktop',
        seed,
        engine: 'both',
        only: 'DESIGN-MODEL-CORE-PLUGIN',
        stateRoot,
        runId: `design-model-core-plugin-s${seed}`,
        expectBaseFile: null,
        isolate: 'inline',
      });
      expect(result.scenarios.map((row) => [row.engine, row.scenario, row.verdict, row.observedReason]))
        .toEqual([
          ['legacy', 'DESIGN-MODEL-CORE-PLUGIN', 'pass', null],
          ['graph', 'DESIGN-MODEL-CORE-PLUGIN', 'pass', null],
        ]);
    });
  }
});

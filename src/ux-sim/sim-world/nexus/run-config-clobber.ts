import { deepStrictEqual, throws } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource,
  resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { reloadAllBuiltins } from '../../../nexus/config/builtins/index.js';
import { migrateLegacyEnvToConfig, type EnvMigrateOpts } from '../../../nexus/config/env-migrate.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { buildUserConfig, resolveNexusRelayConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'NEXUS-RUN-CONFIG-CLOBBER';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'NEXUS startup preserves member relay settings across restart',
  async run(ctx) {
    reloadAllBuiltins();
    const previousDir = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    setElanousConfigDir(ctx.universeRoot);
    try {
      const path = join(ctx.universeRoot, 'config.json');
      const origin = `${cell.toLowerCase()}.invalid`;
      const relay = {
        enabled: true,
        url: `wss://${origin}/host`,
        memberNexusUrl: `https://${origin}`,
        memberKeyFile: join(ctx.universeRoot, 'member.key'),
      };
      const config = {
        nexus: { relay },
        global: { tools: 'readonly' },
        tabs: { 'daemon:1': { enabled: false } },
        extension: { keep: true },
      };
      const before = JSON.stringify(config);
      writeFileSync(path, before);
      const historyDir = join(ctx.universeRoot, 'history');
      const startup = (phase: string, envSource: NonNullable<EnvMigrateOpts['envSource']>) => {
        const state = createNexusState({ nexusVersion: 'synthetic', phase });
        const result = migrateLegacyEnvToConfig({ state, tabs: [], envSource });
        ctx.recorder.event('nexus.config.startup', { phase, migrated: result.migrated.length, synthetic: true });
        return result;
      };

      startup('boot', {});
      deepStrictEqual(readFileSync(path, 'utf8'), before, 'Startup without legacy settings must leave the file intact');
      deepStrictEqual(startup('restart', {
        ELANOUS_TOOLS: 'webterm', ELANOUS_HISTORY_DIR: historyDir,
      }).migrated.map(row => row.switchId), ['global.historyDir'], 'Only the unset history switch migrates');
      const after = readFileSync(path, 'utf8');
      const { version, stateGeneration, ...stored } = JSON.parse(after);
      deepStrictEqual(version, 1);
      deepStrictEqual(typeof stateGeneration === 'number' && stateGeneration >= 1, true);
      deepStrictEqual(stored, { ...config, global: { ...config.global, historyDir } });

      const restartedConfig = resolveNexusRelayConfig(buildUserConfig(path));
      deepStrictEqual(restartedConfig, relay, 'The shared config reader resolves the original member relay');
      startup('restart-with-migrated-env', { ELANOUS_HISTORY_DIR: historyDir });
      deepStrictEqual(readFileSync(path, 'utf8'), after);
      for (const invalid of ['{', JSON.stringify({ ...config, version: 999 })]) {
        writeFileSync(path, invalid);
        throws(() => startup('restart-with-invalid-config', { ELANOUS_HISTORY_DIR: historyDir }));
        deepStrictEqual(readFileSync(path, 'utf8'), invalid, 'A failed merge preserves the original bytes');
      }
      ctx.recorder.event('done-when', { cell, pass: true, synthetic: true });
      return { ok: true };
    } finally {
      if (previousDir === undefined) resetElanousConfigDir();
      else setElanousConfigDir(previousDir, previousSource);
    }
  },
}];

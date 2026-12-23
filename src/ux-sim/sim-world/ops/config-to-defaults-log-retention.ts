import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LogStore } from '../../../mss/logging/log-store.js';
import { buildUserConfig, findRetiredConfigKeysInFile, saveUserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONFIG-TO-DEFAULTS-LOG-RETENTION',
  title: 'Legacy log retention overrides are retired while the store prunes expired entries',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'config.json');
    const instanceName = 'test:retention';
    const disabled = 0;
    writeFileSync(path, JSON.stringify({
      logs: { instanceName, retention: { maxAgeDays: disabled, maxDbMb: disabled, minRetainHours: disabled } },
    }));
    const config = buildUserConfig(path);
    const retired = findRetiredConfigKeysInFile(path).map(key => key.path).sort();
    saveUserConfig(config, path);
    const saved = JSON.parse(readFileSync(path, 'utf8')).logs;
    ctx.recorder.event('legacy-config-loaded-and-saved', { retired, effective: config.logs, saved });

    const store = new LogStore(':memory:', { instance: instanceName });
    try {
      const now = Date.now();
      const dayMs = 86_400_000;
      store.insertBatch([8, 6].map(days => ({
        rec: { ts: new Date(now - days * dayMs).toISOString(), level: 'info' as const, category: 'sim', event: 'sample' },
        surface: 'cli',
      })));
      const retention = store.enforceRetention();
      const survivors = store.count();
      ctx.recorder.event('store-retention-enforced', { ...retention, survivors });

      const expected = ['logs.retention.maxAgeDays', 'logs.retention.maxDbMb', 'logs.retention.minRetainHours'];
      if (JSON.stringify(retired) !== JSON.stringify(expected)
        || 'retention' in config.logs || 'retention' in saved
        || config.logs.instanceName !== instanceName || saved.instanceName !== instanceName
        || retention.deletedByAge !== 1 || survivors !== 1) {
        return { ok: false, reason: 'Legacy config or store retention did not match the contract', diff: JSON.stringify({ retired, saved, retention, survivors }) };
      }
      return { ok: true };
    } finally {
      store.close();
    }
  },
}];

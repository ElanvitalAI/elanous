import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PluginHost } from '../../../plugins/core/host.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as baseScenarios } from './case-repair-a7612731-22153-1-rest-c1.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-65827-PROOF',
    title: 'PR #65827 proof: isolated plugin discovery/activation and static metadata inspection',
    async run(ctx) {
      const baseOutcome = await baseScenarios[0]!.run(ctx);
      if (!baseOutcome.ok) return baseOutcome;

      // Verify static metadata inspection handles missing/null default exports and inferred manifest override
      const builtinDir = join(ctx.universeRoot, 'proof-builtin');
      const userDir = join(ctx.universeRoot, 'proof-user');
      const badDir = join(ctx.universeRoot, 'proof-bad');
      mkdirSync(join(builtinDir, 'same-plugin'), { recursive: true });
      mkdirSync(join(userDir, 'same-plugin'), { recursive: true });
      mkdirSync(join(badDir, 'broken-plugin'), { recursive: true });

      writeFileSync(
        join(badDir, 'broken-plugin', 'plugin.ts'),
        'export const plugin = null;\n',
      );
      writeFileSync(
        join(builtinDir, 'same-plugin', 'plugin.ts'),
        "export default { name: 'same-plugin', version: '1.0.0', panes: {} };\n",
      );
      writeFileSync(
        join(userDir, 'same-plugin', 'plugin.ts'),
        "export default { name: 'same-plugin', version: '2.0.0', panes: {} };\n",
      );

      const logs: string[] = [];
      const host = new PluginHost(
        { log: (msg: string) => logs.push(msg), hudSet: () => {}, requestRender: () => {}, focusPane: () => {} },
        null,
        { userDir, stateRoot: join(ctx.universeRoot, 'proof-state') },
      );

      await (host as unknown as { scanDir(dir: string, source: string): Promise<void> }).scanDir(badDir, 'user');
      if (host.list().length !== 0 || !logs.some(l => l.includes('no default export'))) {
        return simWorldFailure(
          `bad plugin list=${host.list().length} logs=${JSON.stringify(logs)}`,
          'missing or null default export must be logged and skipped without discovery',
        );
      }

      await (host as unknown as { scanDir(dir: string, source: string): Promise<void> }).scanDir(builtinDir, 'builtin');
      await (host as unknown as { scanDir(dir: string, source: string): Promise<void> }).scanDir(userDir, 'user');
      const entries = host.list();
      if (entries.length !== 1 || entries[0]?.source !== 'user' || entries[0]?.plugin.version !== '2.0.0') {
        return simWorldFailure(
          `override entries=${JSON.stringify(entries.map(e => ({ source: e.source, version: e.plugin.version })))}`,
          'user plugin inferred metadata must override built-in plugin with version 2.0.0',
        );
      }

      ctx.recorder.event('proof-65827-verified', {
        badPluginRejected: true,
        overrideVersion: entries[0]?.plugin.version,
      });
      return { ok: true };
    },
  },
];

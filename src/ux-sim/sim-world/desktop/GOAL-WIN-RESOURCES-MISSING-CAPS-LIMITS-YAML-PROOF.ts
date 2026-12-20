import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stringify } from 'yaml';
import caps from '../../../../graphs/policies/desktop-win-native-caps.yaml';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const desktop = join(import.meta.dir, '../../../../apps/desktop');
const limits = 'desktop-win-native-caps-limits.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-RESOURCES-MISSING-CAPS-LIMITS-YAML-PROOF',
  title: 'Windows native menu reads independent capability limits from installed resources',
  async run(ctx) {
    const config = createRequire(import.meta.url)(join(desktop, 'electron-builder.config.cjs'));
    const resources = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'win-resources-'));
    try {
      const target = join(resources, 'graphs/policies', limits);
      for (const entry of config.win.extraResources) {
        if (entry.to !== 'graphs/policies/' + limits) continue;
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(join(desktop, entry.from), target);
      }

      // Preserve main.js's module depth so a checkout cannot supply missing packaged limits.
      const dist = join(resources, 'app.asar/dist');
      const build = await Bun.build({
        entrypoints: [join(desktop, '../../src/platform/win-native-caps.ts')],
        target: 'node', outdir: dist, naming: 'main.js',
      });
      if (!build.success) throw new AggregateError(build.logs);
      const { winNativeCaps }: typeof import('../../../platform/win-native-caps.js') =
        await import(pathToFileURL(join(dist, 'main.js')).href);
      const readFile = () => stringify(caps);
      const rows = winNativeCaps({ readFile });
      writeFileSync(target, '');
      let rejected = false;
      try { winNativeCaps({ readFile }); }
      catch (error) { rejected = String(error).includes('invalid ' + limits + ': max_file_bytes'); }
      ctx.recorder.event('desktop.win-native-limits', { rows: rows.length, rejected });
      return rows.length === caps.capabilities.length && rejected
        ? { ok: true }
        : simWorldFailure(JSON.stringify({ rows: rows.length, rejected }), 'Packaged limits check failed');
    } catch (error) {
      return simWorldFailure(String(error));
    } finally {
      rmSync(resources, { recursive: true, force: true });
    }
  },
}];

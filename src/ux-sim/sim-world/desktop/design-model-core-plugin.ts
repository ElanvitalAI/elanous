// DESIGN-MODEL-CORE-3 — Design plugin declares the shared desktop module.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parsePluginManifest } from '../../../plugins/core/manifest.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const DESIGN_DIR_NAME = 'elanous-design';
const PLUGIN_DIR = join(REPO_ROOT, 'plugins', DESIGN_DIR_NAME);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-MODEL-CORE-PLUGIN',
    title: 'Design plugin declares the shared desktop module',
    async run(ctx) {
      const manifestPath = join(PLUGIN_DIR, 'plugin.json');
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        extensions?: { 'ai.elanous'?: { desktopModule?: unknown; thirdPartyNotices?: unknown; design?: unknown } };
      };
      const parsed = parsePluginManifest(raw);
      const ext = raw.extensions?.['ai.elanous'];
      const desktopModule = typeof ext?.desktopModule === 'string' ? ext.desktopModule : '';
      const noticesFile = typeof ext?.thirdPartyNotices === 'string' ? ext.thirdPartyNotices : '';
      const resolvedDesktopDir = join(REPO_ROOT, desktopModule);
      const resolvedNoticesPath = join(PLUGIN_DIR, noticesFile);

      const actual = {
        manifestId: parsed.id,
        commandNames: parsed.contributes.commands?.map((c) => c.name) ?? [],
        desktopModule,
        desktopModuleDirExists: desktopModule.length > 0 && existsSync(resolvedDesktopDir) && statSync(resolvedDesktopDir).isDirectory(),
        desktopModelExists: desktopModule.length > 0 && existsSync(join(resolvedDesktopDir, 'design-model.ts')),
        noticesDeclared: noticesFile,
        noticesExists: noticesFile.length > 0 && existsSync(resolvedNoticesPath),
      };
      const expected = {
        manifestId: DESIGN_DIR_NAME,
        commandNames: [`${DESIGN_DIR_NAME}.open`],
        desktopModule: 'apps/desktop/src/design/',
        desktopModuleDirExists: true,
        desktopModelExists: true,
        noticesDeclared: 'THIRD_PARTY_NOTICES.md',
        noticesExists: true,
      };

      ctx.recorder.event('desktop.design-model-core-plugin', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        tasks: 3,
        completed: 3,
        hints: 0,
        calls: 2,
        timeMs: 12,
      });

      return isDeepStrictEqual(actual, expected)
        ? { ok: true }
        : {
            ok: false,
            reason: 'design-plugin-manifest-mismatch',
            diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
          };
    },
  },
];

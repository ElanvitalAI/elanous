// DESKTOP-MAIN-BUNDLE-LOADS-1 (C1 · E1 · U1): real desktop bundle-load gate passes on main,
// fails on a reachable top-level import.meta.dir injection, and keeps unreachable E1 control passing.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { copyDesktopImportGraph, desktopProductionFiles, runBundleLoadGate } from './desktop-bundle-load-gate.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-MAIN-BUNDLE-LOADS',
    title: 'Real gate execution distinguishes reachable import.meta.dir regressions from clean and unreachable controls',
    async run(ctx) {
      const workRoot = join(ctx.universeRoot, `bundle-check-${ctx.seed}`);
      mkdirSync(workRoot, { recursive: true });
      const files = desktopProductionFiles(REPO);
      const clean = await runBundleLoadGate(join(REPO, 'apps/desktop/src/main.ts'), workRoot);
      const dirtyCopy = copyDesktopImportGraph(REPO, workRoot);
      const controlCopy = copyDesktopImportGraph(REPO, workRoot);
      try {
        const poison = join(dirtyCopy, 'apps/desktop/src/shell/feature-list.ts');
        writeFileSync(
          poison,
          `const __bundleDir = import.meta.dir;\nif (typeof __bundleDir !== 'string') throw new Error('import.meta.dir is not a directory');\n${readFileSync(poison, 'utf8')}`,
        );
        const dirty = await runBundleLoadGate(join(dirtyCopy, 'apps/desktop/src/main.ts'), workRoot);

        // E1 control: file outside the reachable desktop import graph leaves main load clean
        writeFileSync(join(controlCopy, 'apps/desktop/src/unreachable-edge-helper.ts'), `export const unusedDir = import.meta.dir;\n`);
        const control = await runBundleLoadGate(join(controlCopy, 'apps/desktop/src/main.ts'), workRoot);

        const dirtyRejected = !dirty.ok && /\(void 0\) is not a directory/.test(dirty.reason);
        const metrics = {
          seed: ctx.seed,
          reachableFiles: files.length,
          cleanOk: clean.ok,
          dirtyRejected,
          controlOk: control.ok,
        };
        ctx.recorder.event('desktop.bundle_load_gate', metrics);
        if (!clean.ok || !dirtyRejected || !control.ok || files.length <= 5) {
          return {
            ok: false,
            reason: 'desktop bundle load differential check failed',
            diff: JSON.stringify({ ...metrics, cleanReason: clean.reason, dirtyReason: dirty.reason.slice(0, 200), controlReason: control.reason }),
          };
        }
        return { ok: true };
      } finally {
        rmSync(dirtyCopy, { recursive: true, force: true });
        rmSync(controlCopy, { recursive: true, force: true });
      }
    },
  },
];

// DESKTOP-MAIN-BUNDLE-BUN-IMPORT — the desktop main bundle (Bun.build of apps/desktop/src/main.ts · target node, as
// build-main.ts) builds, and nothing in it imports the Bun builtin 'bun'. Found 12-18 on the 0.4.18 cut (28693b42): the
// Windows signed build:main failed in 4 s with «Browser build cannot import Bun builtin: "bun"» (land-graph/win-real-machine.ts ·
// win-receipt-runner.ts) because the browser session actor (VIEW-BROWSER-AGENT-TAB) pulled three heavy chains into the bundle.
// The fix split three leaf modules; this scene proves each cut is load-bearing:
// C1 the real main bundle builds with zero 'bun' importers · C2 re-wiring any one importer back to its old heavy module
// (mutation, in the build only) makes the same build RED with the Bun-builtin error. 🔗 내부 문서 `DESKTOP-APP`
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { BunPlugin } from 'bun';
import { buildMainForSmoke } from '../../../../apps/desktop/scripts/boot-smoke.js';
import type { SimWorldScenario } from '../types.js';

const SRC = resolve(import.meta.dir, '../../..');
/** Bun's refusal of the 'bun' builtin in a node-target build (wording differs once a resolve plugin is present). */
const BUN_BUILTIN_RED = /(Bun builtin|Could not resolve): "bun"/;

/** The three cuts: importer → (leaf it now imports, heavy module it used to import). */
export const BUNDLE_CUTS: ReadonlyArray<{ importer: string; leaf: string; heavy: string }> = [
  { importer: 'harness/control-inbox.ts', leaf: './detached-frame.js', heavy: 'harness/dispatch-detached.ts' },
  { importer: 'resource-ledger/llm-policy-events.ts', leaf: '../kit/resource-facts/llm-level-vocab.js', heavy: 'kit/resource-facts/llm-accounts.ts' },
  { importer: 'resource-ledger/world-register.ts', leaf: './world-host-key.js', heavy: 'resource-ledger/world-discover.ts' },
];

/** Records every module that imports 'bun' (kept external so the build finishes and names them all). */
function bunImportWatch(seen: Set<string>): BunPlugin {
  return { name: 'bun-import-watch', setup(build) {
    build.onResolve({ filter: /^bun$/ }, (args) => { seen.add(args.importer); return { path: 'bun', external: true }; });
  } };
}

/** Mutation: send one importer's leaf import back to the heavy module it used before the fix. */
function revertCut(cut: typeof BUNDLE_CUTS[number]): BunPlugin {
  const importer = join(SRC, cut.importer);
  return { name: `revert-${cut.importer}`, setup(build) {
    build.onResolve({ filter: /.*/ }, (args) =>
      args.importer === importer && args.path === cut.leaf ? { path: join(SRC, cut.heavy) } : undefined);
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MAIN-BUNDLE-BUN-IMPORT',
  title: 'The desktop main bundle builds for Node with no Bun-builtin import (each leaf cut is load-bearing)',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'desktop-bun-import-'));
    try {
      // C1 — the real bundle builds; nothing in it imports 'bun'
      const seen = new Set<string>();
      await buildMainForSmoke(join(work, 'watch'), [bunImportWatch(seen)]);
      const strict = await buildMainForSmoke(join(work, 'dist')).then(() => true, () => false);
      ctx.recorder.event('desktop.bundle.build', { ok: strict, bunImporters: [...seen].map(p => p.slice(dirname(SRC).length + 1)) });
      if (!strict || seen.size) return { ok: false, diff: `desktop main bundle: build ok=${strict} · 'bun' importers: ${[...seen].join(', ') || 'none'}` };
      // C2 — revert one cut at a time (mutation only inside this build) → the same build is RED with the Bun-builtin error
      for (const cut of BUNDLE_CUTS) {
        const red = await buildMainForSmoke(join(work, `revert-${BUNDLE_CUTS.indexOf(cut)}`), [revertCut(cut)])
          .then(() => '', (e: unknown) => String((e as AggregateError).errors?.map(String).join('\n') ?? e));
        ctx.recorder.event('desktop.bundle.revert', { importer: cut.importer, red: BUN_BUILTIN_RED.test(red) });
        if (!BUN_BUILTIN_RED.test(red)) return { ok: false, diff: `reverting ${cut.importer} → ${cut.heavy} did not turn the desktop build RED (${red.slice(0, 200) || 'built'})` };
      }
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];

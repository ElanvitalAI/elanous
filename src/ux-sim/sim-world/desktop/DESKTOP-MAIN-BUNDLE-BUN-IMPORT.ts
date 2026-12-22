// DESKTOP-MAIN-BUNDLE-BUN-IMPORT — the desktop main bundle (apps/desktop/src/main.ts, built like build-main.ts) carries no Bun
// builtin and loads under Node, Electron's runtime. 12-18: the build itself failed on "bun". 12-22 (synthetic replay of the real
// Mac failure): a shared browser module imported log-store.ts → bun:sqlite; Bun kept it external, the build stayed green and the
// installed app stopped before its first window with ERR_UNSUPPORTED_ESM_URL_SCHEME.
// C1 the current bundle has no Bun builtin left and loads · C2 letting bun:* through again (mutation, in the build only) builds
// but the load is RED · C3 the build gate withdraws the output of an app that shows no window, and keeps a good one ·
// C4 where Windows refuses the instance lock and no app runs, the app opens (a real second launch still ends); a folder that
// cannot move keeps the failure's reason and loses its installer.
// 🔗 내부 문서 `DESKTOP-APP`
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BunPlugin } from 'bun';
import { bootSmoke, buildMainForSmoke } from '../../../../apps/desktop/scripts/boot-smoke.js';
import { desktopMainPlugins } from '../../../../apps/desktop/scripts/build-main.js';
import { gateBuiltApp } from '../../../../apps/desktop/scripts/dist.js';
import type { SimWorldScenario } from '../types.js';

const BUN_BUILTIN = /(?:from |import |require\(|import\()\s*["']bun(?::(?!wrap)[a-z]+)?["']/;
const runtime = { command: 'node', name: 'node', env: {} };

/** Mutation: the 12-22 shape — only the bare "bun" is stubbed, bun:* stays external. */
const letBunSchemeThrough: BunPlugin = { name: 'let-bun-scheme-through', setup(build) {
  build.onResolve({ filter: /^bun:(?!wrap$)/ }, args => ({ path: args.path, external: true }));
} };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-MAIN-BUNDLE-BUN-IMPORT',
  title: 'The desktop main bundle carries no Bun builtin and loads; an app without a first window leaves no installer',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'desktop-bun-import-'));
    try {
      const bundle = await buildMainForSmoke(join(work, 'main'));
      const left = BUN_BUILTIN.exec(readFileSync(bundle, 'utf8'))?.[0] ?? null;
      const main = bootSmoke(bundle, { runtime });
      ctx.recorder.event('desktop.bundle.load', { ok: main.ok, left, code: main.code ?? null });
      if (left || !main.ok) return { ok: false, diff: `desktop main bundle: left=${left} · ${main.code ?? ''} ${main.detail}` };

      const old = bootSmoke(await buildMainForSmoke(join(work, 'old'), [letBunSchemeThrough, ...desktopMainPlugins]), { runtime });
      ctx.recorder.event('desktop.bundle.bun-scheme', { ok: old.ok, code: old.code ?? null });
      if (old.ok || old.code !== 'ERR_UNSUPPORTED_ESM_URL_SCHEME') return { ok: false, diff: `bun:* let through was not RED: ${JSON.stringify(old)}` };

      for (const ok of [false, true]) {
        const output = join(work, `release-${ok}`);
        mkdirSync(output);
        writeFileSync(join(output, 'Elanous-setup.exe'), 'installer');
        // synthetic event: the launch observer saw (or never saw) a first window
        const verdict = await gateBuiltApp(output, 'win', async () => ({ ok, ms: 1, detail: ok ? 'first window drew a page' : 'no first window' }));
        const kept = existsSync(join(output, 'Elanous-setup.exe'));
        ctx.recorder.event('desktop.first-window.gate', { ok: verdict.ok, kept });
        if (verdict.ok !== ok || kept !== ok) return { ok: false, diff: `first window ${ok} → verdict ${verdict.ok}, installer kept ${kept}` };
      }
      // 12-22 replay (the signing build's temporary account): that account may not create the lock behind «one app at a time», and
      // Windows refused to move the output folder, which threw the reason away and left the refused installer there.
      // The real main entry, with the lock refused: of three launches at the same moment one stays, the others hand their command line
      // to it and end; what a crashed app left behind does not stop the next launch.
      const home = join(work, 'low-home'), profile = join(home, 'userData');
      mkdirSync(profile, { recursive: true });
      const start = (launches: number, holdMs: number) => { const seen = bootSmoke(bundle, { runtime, lockRefused: { home, launches, holdMs } });
        return seen.ok ? `${launches - seen.quits!} open, ${seen.quits} ended` : `${seen.code} ${seen.detail}`; };
      const together = start(3, 3_000);
      const routed = existsSync(join(profile, 'app-launch-focus.json')) && !readdirSync(profile).some(name => name.startsWith('elanous-launch'));
      writeFileSync(join(profile, 'elanous-running'), '1');
      const afterCrash = start(3, 3_000);
      const busy = join(work, 'release-busy');
      mkdirSync(busy);
      writeFileSync(join(busy, 'Elanous-setup.exe'), 'installer');
      const said: string[] = [], log = console.log;
      console.log = (...line: unknown[]) => { said.push(line.join(' ')); log(...line); };
      const held = await gateBuiltApp(busy, 'win', async () => ({ ok: false, ms: 1, detail: 'app exited (0)' }), () => { said.push('move'); throw new Error('EPERM'); }, 0).finally(() => { console.log = log; });
      const low = { together, routed, afterCrash, reason: held.detail, logged: said[0]?.includes('app exited (0)') === true && said[1] === 'move', moved: !existsSync(busy), installerLeft: existsSync(join(busy, 'Elanous-setup.exe')) };
      ctx.recorder.event('desktop.first-window.low-privilege', low);
      if (together !== '1 open, 2 ended' || !routed || afterCrash !== '1 open, 2 ended' || !low.logged || low.reason !== 'app exited (0)' || low.moved || low.installerLeft) return { ok: false, diff: `temporary account: ${JSON.stringify(low)}` };
      return { ok: true };
    } finally { rmSync(work, { recursive: true, force: true }); }
  },
}];

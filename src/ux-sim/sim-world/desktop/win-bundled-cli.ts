// DESKTOP-WIN-BUNDLED-CLI (12-11 01:28 Windows zero-base run: the app carried its own CLI package, the WSL kit installed the public
// 0.4.10 — no `eln ai`). Scenes through the real first-run (FirstRunSetup on win32, fake kit runner) and the kit's own step 6
// (bash, replayed in a throwaway HOME with fake installers) — no Windows, no network:
//   DESKTOP-WIN-BUNDLED-CLI           zero base + the package inside the app → the kit gets it → elanous-ready 0.4.11-dev.0
//   DESKTOP-WIN-BUNDLED-CLI-FALLBACK  no package inside → the feed's same release → otherwise latest (the old path, said in the log)
//   DESKTOP-WIN-BUNDLED-CLI-RAISE     WSL CLI 0.4.10 (today's machine) → raised to the app's release · 0.4.12 → left alone
import assert from 'node:assert/strict';
import { APP, BUNDLED, FRESH, replayStep6, windowsFirstRun } from '../../../../apps/desktop/src/first-run-win-bundled-cli.fixture.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-WIN-BUNDLED-CLI',
    title: 'Zero-base Windows: the package inside the app goes to the WSL kit → the CLI in WSL is the app\'s release',
    async run(ctx) {
      const r = await windowsFirstRun({ detected: FRESH, bundled: BUNDLED });
      assert.deepEqual(r.kitRuns.map((k) => k.cliPackage), [{ version: APP, installer: BUNDLED.installer, tarball: BUNDLED.tarball }]);
      assert.deepEqual(r.urls, [], 'offline: the package inside the app needs no network');
      assert.equal(r.kit?.detail, `WSL, Ubuntu and Elanous ${APP} (this app's release) are installed`);
      const before = replayStep6({ installed: null, source: false });
      assert.equal(before.version, '0.4.10', 'without the package the kit installs the public latest (today\'s defect)');
      const after = replayStep6({ installed: null, source: true });
      assert.equal(after.code, 0);
      assert.equal(after.version, APP);
      assert.ok(after.out.includes(`elanous-ready ${APP}`));
      ctx.recorder.event('desktop.win-bundled-cli', { before: before.version, after: after.version });
      return { ok: true };
    },
  },
  {
    id: 'DESKTOP-WIN-BUNDLED-CLI-FALLBACK',
    title: 'No package inside the app → the feed\'s same release → otherwise the latest, said in the log',
    async run(ctx) {
      const feed = await windowsFirstRun({ detected: FRESH, bundled: null, feed: true });
      assert.equal(feed.kitRuns[0]?.cliPackage?.version, APP);
      assert.ok(feed.log.includes(`[setup] this app's release: Elanous ${APP} from the update feed (dev)`));
      const none = await windowsFirstRun({ detected: FRESH, bundled: null, feed: false });
      assert.equal(none.kitRuns[0]?.cliPackage, undefined);
      assert.ok(none.log.some((l) => l.includes('the kit installs the latest public release')));
      ctx.recorder.event('desktop.win-bundled-cli.fallback', { feed: feed.kitRuns[0]?.cliPackage?.version ?? null, none: null });
      return { ok: true };
    },
  },
  {
    id: 'DESKTOP-WIN-BUNDLED-CLI-RAISE',
    title: 'WSL CLI older than the app → raised (kit + health steps, daemon restarted) · newer → left alone',
    async run(ctx) {
      const healthy = await windowsFirstRun({
        detected: { state: 'healthy', bin: 'wsl', baseUrl: 'http://127.0.0.1:7777', cliVersion: '0.4.10' }, bundled: BUNDLED,
        kitLines: [`elanous-cli-source ${APP} (this app's release; installed 0.4.10)`, `elanous-ready ${APP}`],
      });
      assert.deepEqual(healthy.steps, ['kit', 'health', 'open']);
      assert.equal(healthy.kit?.detail, `Elanous 0.4.10 → ${APP} (this app's release)`);
      const raised = replayStep6({ installed: '0.4.10', source: true });
      assert.equal(raised.version, APP);
      assert.ok(raised.out.includes('systemctl --user restart elanous-nexus.service'));
      const newer = await windowsFirstRun({ detected: { state: 'healthy', bin: 'wsl', baseUrl: 'http://127.0.0.1:7777', cliVersion: '0.4.12' }, bundled: BUNDLED });
      assert.deepEqual(newer.steps, ['open']);
      const kept = replayStep6({ installed: '0.4.12', source: true });
      assert.equal(kept.version, '0.4.12');
      ctx.recorder.event('desktop.win-bundled-cli.raise', { raised: raised.version, kept: kept.version });
      return { ok: true };
    },
  },
];

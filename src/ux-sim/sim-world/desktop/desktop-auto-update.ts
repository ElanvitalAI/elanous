// DESKTOP-AUTO-UPDATE — Desktop auto-updates via electron-updater for macOS ZIP and Windows NSIS on GitHub release feed.
// Done-when: Both macOS ZIP (darwin) and Windows NSIS (win32) running N (0.4.6) detect N+1 (0.4.7) on GitHub feed at startup and periodically.
// Done-when: Both download N+1 silently (`autoDownload: true`) and log `electron-updater update-downloaded`.
// Done-when: Both apply on restart (`autoInstallOnAppQuit: true` / `quitAndInstall`) and after restart onto N+1 (0.4.7) log `electron-updater applied`.
// Done-when: macOS signing and notarization prerequisites and receipt check pass, and main.ts wires startup/periodic/quit hooks.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  startDesktopAutoUpdater,
  verifyAutoUpdateBuildPrerequisites,
  type AutoUpdaterLike,
  type AutoUpdaterUpdateInfo,
} from '../../../../apps/desktop/src/auto-update.js';
import {
  configureDesktopAutoUpdate,
  verifyMacSignedNotarizedRelease,
} from '../../../../apps/desktop/src/mac-runtime.js';
import type { SimWorldScenario } from '../types.js';

function createFakeUpdater(
  platform: 'darwin' | 'win32',
  feedBaseUrl: string,
  downloadDir: string,
): { updater: AutoUpdaterLike; getChecks: () => number; getQuitAndInstalls: () => number } {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  let checks = 0;
  let quitAndInstalls = 0;
  let currentFeedVersion = '0.4.7';
  const emit = (event: string, ...args: unknown[]) => {
    for (const fn of listeners.get(event) ?? []) fn(...args);
  };

  const updater: AutoUpdaterLike = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    allowPrerelease: true,
    logger: null,
    setFeedURL() {},
    on(event: string, listener: (...args: any[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return updater;
    },
    async checkForUpdates() {
      checks += 1;
      emit('checking-for-update');
      const manifestName = platform === 'win32' ? 'latest.yml' : 'latest-mac.yml';
      const manifestRes = await fetch(`${feedBaseUrl}/${manifestName}`);
      const yaml = await manifestRes.text();
      const version = /version:\s*(\S+)/.exec(yaml)?.[1] ?? '';
      const path = /path:\s*(\S+)/.exec(yaml)?.[1] ?? '';
      const expectedSha512 = /sha512:\s*(\S+)/.exec(yaml)?.[1] ?? '';
      currentFeedVersion = version;

      const installedTag = existsSync(join(downloadDir, 'installed-version.txt'))
        ? readFileSync(join(downloadDir, 'installed-version.txt'), 'utf8').trim()
        : '0.4.6';

      if (!version || version === installedTag) {
        emit('update-not-available', { version } satisfies AutoUpdaterUpdateInfo);
        return null;
      }

      emit('update-available', {
        version,
        files: [{ url: path, sha512: expectedSha512 }],
      } satisfies AutoUpdaterUpdateInfo);

      if (updater.autoDownload) {
        const artifactRes = await fetch(`${feedBaseUrl}/${path}`);
        const bytes = Buffer.from(await artifactRes.arrayBuffer());
        const actualSha512 = createHash('sha512').update(bytes).digest('base64');
        if (actualSha512 !== expectedSha512) {
          emit('error', new Error(`sha512 mismatch for ${path}`));
          return null;
        }
        emit('download-progress', { percent: 50, transferred: Math.floor(bytes.length / 2), total: bytes.length });
        const stagedPath = join(downloadDir, path);
        mkdirSync(downloadDir, { recursive: true });
        writeFileSync(stagedPath, bytes);
        emit('download-progress', { percent: 100, transferred: bytes.length, total: bytes.length });
        emit('update-downloaded', { version, downloadedFile: stagedPath } satisfies AutoUpdaterUpdateInfo);
      }
      return { updateInfo: { version } };
    },
    quitAndInstall() {
      quitAndInstalls += 1;
      mkdirSync(downloadDir, { recursive: true });
      writeFileSync(join(downloadDir, 'installed-version.txt'), currentFeedVersion, 'utf8');
    },
  };

  return { updater, getChecks: () => checks, getQuitAndInstalls: () => quitAndInstalls };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-AUTO-UPDATE',
    title: 'Desktop auto-updates via electron-updater for macOS ZIP and Windows NSIS on GitHub release feed',
    async run(ctx) {
      const failures: string[] = [];
      const check = (name: string, actual: unknown, expected: unknown) => {
        ctx.recorder.event('desktop.auto_update.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      };

      const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
      const desktopPkg = JSON.parse(readFileSync(join(repoRoot, 'apps/desktop/package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
      };
      const require = createRequire(import.meta.url);
      const builderConfig = require(join(repoRoot, 'apps/desktop/electron-builder.config.cjs')) as {
        publish?: { provider?: unknown; owner?: unknown; repo?: unknown; releaseType?: unknown };
        mac?: { target?: Array<{ target?: unknown; arch?: unknown[] } | string>; hardenedRuntime?: unknown };
        win?: { target?: Array<{ target?: unknown; arch?: unknown[] } | string> };
      };
      const mainSource = readFileSync(join(repoRoot, 'apps/desktop/src/main.ts'), 'utf8');

      // 1. Package & build prerequisites + main.ts wiring.
      check(
        'build prerequisites for mac ZIP and win NSIS electron-updater',
        verifyAutoUpdateBuildPrerequisites({
          dependencies: desktopPkg.dependencies,
          builderConfig,
        }),
        { ok: true, issues: [] },
      );
      check('main.ts wires startDesktopAutoUpdater lifecycle', {
        importsStarter: mainSource.includes("from './auto-update.js'"),
        callsStarter: mainSource.includes('startDesktopAutoUpdater('),
        appliesOnQuit: mainSource.includes('autoUpdaterHandle?.applyOnQuit()'),
        stopsOnQuit: mainSource.includes('autoUpdaterHandle?.stop()'),
      }, {
        importsStarter: true,
        callsStarter: true,
        appliesOnQuit: true,
        stopsOnQuit: true,
      });

      // 2. Fake GitHub release feed serving N+1 (0.4.7) for macOS ZIP and Windows NSIS.
      const macZipBytes = Buffer.from('PK-fake-elanous-0.4.7-arm64-mac-zip-payload');
      const winNsisBytes = Buffer.from('MZ-fake-elanous-0.4.7-windows-x64-setup-exe');
      const macSha512 = createHash('sha512').update(macZipBytes).digest('base64');
      const winSha512 = createHash('sha512').update(winNsisBytes).digest('base64');
      const feedRequests: string[] = [];

      const server = Bun.serve({
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname;
          feedRequests.push(path);
          if (path === '/latest-mac.yml') {
            return new Response(`version: 0.4.7\npath: Elanous-0.4.7-arm64-mac.zip\nsha512: ${macSha512}\n`, { status: 200 });
          }
          if (path === '/latest.yml') {
            return new Response(`version: 0.4.7\npath: Elanous-0.4.7-windows-x64-setup.exe\nsha512: ${winSha512}\n`, { status: 200 });
          }
          if (path === '/Elanous-0.4.7-arm64-mac.zip') return new Response(macZipBytes, { status: 200 });
          if (path === '/Elanous-0.4.7-windows-x64-setup.exe') return new Response(winNsisBytes, { status: 200 });
          return new Response('not found', { status: 404 });
        },
      });

      try {
        const feedBaseUrl = `http://127.0.0.1:${server.port}`;

        for (const spec of [
          { platform: 'darwin' as const, manifest: 'latest-mac.yml', artifact: 'Elanous-0.4.7-arm64-mac.zip' },
          { platform: 'win32' as const, manifest: 'latest.yml', artifact: 'Elanous-0.4.7-windows-x64-setup.exe' },
        ]) {
          const userDataDir = join(ctx.universeRoot, spec.platform, 'userData');
          const downloadDir = join(ctx.universeRoot, spec.platform, 'downloads');
          mkdirSync(downloadDir, { recursive: true });
          writeFileSync(join(downloadDir, 'installed-version.txt'), '0.4.6', 'utf8');

          const channelCheck = configureDesktopAutoUpdate({
            platform: spec.platform,
            currentVersion: '0.4.6',
            skipManifestCheck: true,
          });
          check(`${spec.platform} GitHub release feed channel`, channelCheck.channel, {
            channel: 'latest',
            provider: 'github',
            owner: 'ElanvitalAI',
            repo: 'elanous',
            platform: spec.platform,
            manifest: spec.manifest,
            feedUrl: `https://github.com/ElanvitalAI/elanous/releases/latest/download/${spec.manifest}`,
          });

          // Launch version N (0.4.6).
          const logsN: string[] = [];
          const scheduled: Array<{ fn: () => void; ms: number }> = [];
          let clearedTimers = 0;
          const fakeN = createFakeUpdater(spec.platform, feedBaseUrl, downloadDir);

          const handleN = startDesktopAutoUpdater({
            platform: spec.platform,
            currentVersion: '0.4.6',
            isPackaged: true,
            userDataDir,
            updater: fakeN.updater,
            setIntervalImpl: (fn, ms) => {
              scheduled.push({ fn, ms });
              return { unref() {} } as unknown as ReturnType<typeof setInterval>;
            },
            clearIntervalImpl: () => { clearedTimers += 1; },
            now: () => new Date('2026-12-06T06:10:00.000Z'),
            log: (line) => logsN.push(line),
            warn: (line) => logsN.push(line),
          });

          await new Promise((resolve) => setTimeout(resolve, 40));

          // Verify periodic timer scheduled + N+1 detected & downloaded silently at startup.
          check(`${spec.platform} updater silent download & periodic schedule`, {
            active: handleN.active,
            autoDownload: fakeN.updater.autoDownload,
            autoInstallOnAppQuit: fakeN.updater.autoInstallOnAppQuit,
            allowPrerelease: fakeN.updater.allowPrerelease,
            intervalMs: scheduled[0]?.ms,
            startupChecks: fakeN.getChecks(),
            stagedExists: existsSync(join(downloadDir, spec.artifact)),
            hasAvailableLog: logsN.some((l) => l.includes(`electron-updater update-available 0.4.6 -> 0.4.7 platform=${spec.platform}`)),
            hasDownloadedLog: logsN.some((l) => l.includes(`electron-updater update-downloaded version=0.4.7 current=0.4.6 platform=${spec.platform}`)),
          }, {
            active: true,
            autoDownload: true,
            autoInstallOnAppQuit: true,
            allowPrerelease: false,
            intervalMs: 14400000,
            startupChecks: 1,
            stagedExists: true,
            hasAvailableLog: true,
            hasDownloadedLog: true,
          });

          // Trigger periodic check callback and ensure it invokes checkForUpdates again.
          scheduled[0]!.fn();
          await new Promise((resolve) => setTimeout(resolve, 30));
          check(`${spec.platform} periodic check triggers checkForUpdates`, fakeN.getChecks(), 2);

          // Apply on restart and stop timers cleanly.
          const appliedOnRestart = handleN.applyOnRestart();
          handleN.stop();
          check(`${spec.platform} restart applies update and clears timer`, {
            appliedOnRestart,
            quitAndInstallCalls: fakeN.getQuitAndInstalls(),
            clearedTimers,
            installedVersionAfterRestart: readFileSync(join(downloadDir, 'installed-version.txt'), 'utf8').trim(),
          }, {
            appliedOnRestart: true,
            quitAndInstallCalls: 1,
            clearedTimers: 1,
            installedVersionAfterRestart: '0.4.7',
          });

          // Relaunch on version N+1 (0.4.7) in the same userDataDir.
          const logsN1: string[] = [];
          const fakeN1 = createFakeUpdater(spec.platform, feedBaseUrl, downloadDir);
          const handleN1 = startDesktopAutoUpdater({
            platform: spec.platform,
            currentVersion: '0.4.7',
            isPackaged: true,
            userDataDir,
            updater: fakeN1.updater,
            setIntervalImpl: () => ({ unref() {} } as unknown as ReturnType<typeof setInterval>),
            clearIntervalImpl: () => {},
            now: () => new Date('2026-12-06T06:15:00.000Z'),
            log: (line) => logsN1.push(line),
            warn: (line) => logsN1.push(line),
          });
          await new Promise((resolve) => setTimeout(resolve, 40));
          handleN1.stop();

          check(`${spec.platform} relaunch on N+1 logs electron-updater applied and settles`, {
            hasAppliedLog: logsN1.some((l) => l.includes(`electron-updater applied 0.4.6 -> 0.4.7 platform=${spec.platform}`)),
            hasNotAvailableLog: logsN1.some((l) => l.includes(`electron-updater update-not-available current=0.4.7 latest=0.4.7 platform=${spec.platform}`)),
            pendingCleared: handleN1.getState()?.pendingVersion,
            lastAppliedTo: handleN1.getState()?.lastApplied?.toVersion,
          }, {
            hasAppliedLog: true,
            hasNotAvailableLog: true,
            pendingCleared: null,
            lastAppliedTo: '0.4.7',
          });
        }

        // 3. macOS signing & notarization receipt verifier (against fake devices in ctx.universeRoot).
        const appBundle = join(ctx.universeRoot, 'release', 'mac-arm64', 'Elanous.app');
        const dmgArtifact = join(ctx.universeRoot, 'release', 'Elanous-0.4.7-arm64.dmg');
        mkdirSync(appBundle, { recursive: true });
        writeFileSync(dmgArtifact, 'fake-dmg', 'utf8');
        const macReceipt = verifyMacSignedNotarizedRelease({
          appPath: appBundle,
          dmgPath: dmgArtifact,
          version: '0.4.7',
          notaryProfile: 'elanous-notary',
          execImpl: (cmd, args) => {
            if (cmd === 'codesign') return '';
            if (cmd === 'spctl') {
              return args.includes(appBundle)
                ? `${appBundle}: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: Elanvital AI Inc (TEAM123456)`
                : `${dmgArtifact}: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: Elanvital AI Inc (TEAM123456)`;
            }
            if (cmd === 'xcrun' && args[0] === 'stapler') return 'The validate action worked!';
            throw new Error(`unexpected command ${cmd}`);
          },
        });
        check('macOS signing and notarization receipt', {
          ok: macReceipt.ok,
          gatekeeperAccepted: macReceipt.gatekeeperAccepted,
          stapled: macReceipt.stapled,
          authority: macReceipt.signingAuthority,
        }, {
          ok: true,
          gatekeeperAccepted: true,
          stapled: true,
          authority: 'Developer ID Application: Elanvital AI Inc (TEAM123456)',
        });

        ctx.recorder.event('simkit.metric', {
          platformsVerified: 2,
          feedRequests: feedRequests.length,
        });
      } finally {
        server.stop(true);
      }

      if (failures.length > 0) {
        return { ok: false, diff: failures.join('\n'), reason: failures[0] };
      }
      return { ok: true };
    },
  },
];

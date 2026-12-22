import feedPolicy from '../../../../graphs/policies/desktop-update-feed.yaml';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDesktopAutoUpdater, type AutoUpdaterLike, type UpdateCheckStatus } from '../../../../apps/desktop/src/auto-update.js';
import { UPDATE_CHECK_FAILED_LABEL, updateStatusMenuItems } from '../../../../apps/desktop/src/features/updates/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GITHUB_404 = 'HttpError: 404 \n"method: GET url: https://github.com/ElanvitalAI/elanous/releases/download/v0.4.17/latest-mac.yml"\nCannot find latest-mac.yml in the latest release artifacts';
const OFFLINE = 'net::ERR_INTERNET_DISCONNECTED';
const ZIP_404 = 'HttpError: 404 \n"method: GET url: https://github.com/ElanvitalAI/elanous/releases/download/v0.4.17/Elanous-0.4.17-arm64-mac.zip"';

async function check(platform: 'darwin' | 'win32', message: string): Promise<{ status: UpdateCheckStatus | null; menu: string[]; warned: number }> {
  const emitter = new EventEmitter();
  const updater = Object.assign(emitter, {
    autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: true, logger: null,
    setFeedURL() {},
    async checkForUpdates() { throw new Error(message); },
    quitAndInstall() {},
  }) as unknown as AutoUpdaterLike;
  const userDataDir = mkdtempSync(join(tmpdir(), 'mac-feed-404-'));
  const warnings: string[] = [];
  try {
    const handle = startDesktopAutoUpdater({
      feed: feedPolicy.public_feed_base, platform, currentVersion: '0.4.17', isPackaged: true, updater, userDataDir,
      log: () => {}, warn: line => warnings.push(line),
      setIntervalImpl: () => ({ unref() {} } as unknown as ReturnType<typeof setInterval>),
      clearIntervalImpl: () => {},
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const status = handle.getCheckStatus();
    handle.stop();
    const menu = updateStatusMenuItems(status, () => {}).map(item => String(item.label ?? ''));
    return { status, menu, warned: warnings.filter(line => line.includes('check failed')).length };
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAC-UPDATER-FEED-404-UPTODATE',
    title: 'Mac and Windows missing manifests report a failed update check',
    async run(ctx) {
      const cases = [
        { name: 'mac feed 404', platform: 'darwin' as const, message: GITHUB_404, ok: false, menu: [UPDATE_CHECK_FAILED_LABEL], warned: 1 },
        { name: 'mac offline', platform: 'darwin' as const, message: OFFLINE, ok: false, menu: [UPDATE_CHECK_FAILED_LABEL], warned: 1 },
        { name: 'mac zip 404 (not the manifest)', platform: 'darwin' as const, message: ZIP_404, ok: false, menu: [UPDATE_CHECK_FAILED_LABEL], warned: 1 },
        { name: 'windows feed 404', platform: 'win32' as const, message: GITHUB_404, ok: false, menu: [UPDATE_CHECK_FAILED_LABEL], warned: 1 },
      ];
      for (const expected of cases) {
        const got = await check(expected.platform, expected.message);
        ctx.recorder.event('desktop.update-check', { case: expected.name, ok: got.status?.ok ?? null, menu: got.menu, warned: got.warned });
        if ((got.status?.ok ?? null) !== expected.ok || JSON.stringify(got.menu) !== JSON.stringify(expected.menu) || got.warned !== expected.warned) {
          const reason = `${expected.name}: ok=${got.status?.ok ?? null} menu=${JSON.stringify(got.menu)} warned=${got.warned}`;
          return simWorldFailure(reason, reason);
        }
      }
      return { ok: true };
    },
  },
];

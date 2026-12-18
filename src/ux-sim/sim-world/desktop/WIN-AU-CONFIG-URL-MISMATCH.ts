// WIN-AU-CONFIG-URL-MISMATCH — the signed Windows config writes a generic app-update.yml url, and an installed
// app-update.yml without url (0.4.18) is judged against the build-embedded feed. Signer and sha512 checks stay.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDesktopAutoUpdater, windowsUpdateFeed, type AutoUpdaterLike } from '../../../../apps/desktop/src/auto-update.js';
import type { SimWorldScenario } from '../types.js';

const require = createRequire(import.meta.url);
const desktop = join(import.meta.dir, '../../../../apps/desktop');

function fakeUpdater(config: { publisherName: string; url?: string }, downloaded: () => object): AutoUpdaterLike {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  return {
    configOnDisk: { value: Promise.resolve(config) },
    autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: true,
    setFeedURL() {},
    on(event: string, fn: (...args: any[]) => void) { listeners.set(event, [...(listeners.get(event) ?? []), fn]); return this; },
    async checkForUpdates() { for (const fn of listeners.get('update-downloaded') ?? []) fn(downloaded()); return null; },
    quitAndInstall() {},
  } as AutoUpdaterLike;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-AU-CONFIG-URL-MISMATCH',
  title: 'Windows auto-update accepts a signed download whose app-update.yml has no url only via the embedded feed',
  async run(ctx) {
    const stable = windowsUpdateFeed();
    const studio = windowsUpdateFeed(`fixture-${ctx.seed}`);
    const signed = require(join(desktop, 'build/windows-signing.cjs'))({
      ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://fixture.codesigning.azure.net',
      ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'fixture', ELANOUS_WINDOWS_SIGNING_PROFILE: 'fixture',
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Fixture Publisher',
    }, 'win32', undefined, () => '{"dpapi":true,"logonType":"Interactive","next":"continue"}');
    const dir = mkdtempSync(join(tmpdir(), 'win-au-url-'));
    const outcomes: Record<string, boolean> = {};
    try {
      const file = join(dir, 'setup.exe');
      const body = `installer-${ctx.seed}`;
      writeFileSync(file, body);
      const sha512 = createHash('sha512').update(body).digest('base64');
      const publisher = randomUUID();
      const cases: Array<[string, string | undefined, string | undefined, string]> = [
        ['no url + embedded matches', undefined, stable, publisher],
        ['no url + embedded differs', undefined, studio, publisher],
        ['no url + nothing embedded', undefined, undefined, publisher],
        ['url differs + embedded matches', studio, stable, publisher],
        ['no url + wrong signer', undefined, stable, randomUUID()],
      ];
      for (const [name, url, embeddedFeed, signer] of cases) {
        const handle = startDesktopAutoUpdater({
          platform: 'win32', currentVersion: '0.4.18', isPackaged: true, userDataDir: dir, feed: stable, embeddedFeed,
          updater: fakeUpdater({ publisherName: publisher, ...(url ? { url } : {}) },
            () => ({ version: '0.4.19', downloadedFile: file, files: [{ url: 'setup.exe', sha512 }] })),
          verifySigner: async () => ({ valid: true, publisher: signer }),
          setIntervalImpl: () => ({ unref() {} } as unknown as ReturnType<typeof setInterval>), clearIntervalImpl: () => {},
        });
        try { outcomes[name] = await handle.checkNow(); } finally { handle.stop(); }
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const checks = {
      'signed publish generic url': signed.publish?.provider === 'generic' && signed.publish.url === stable,
      'accept embedded match': outcomes['no url + embedded matches'] === true,
      'reject embedded mismatch': outcomes['no url + embedded differs'] === false,
      'reject nothing embedded': outcomes['no url + nothing embedded'] === false,
      'present url still decides': outcomes['url differs + embedded matches'] === false,
      'signer still checked': outcomes['no url + wrong signer'] === false,
    };
    for (const [name, ok] of Object.entries(checks)) ctx.recorder.event('desktop.win-au-config-url.check', { name, ok });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: 'Windows auto-update feed check differs', diff: failed.join(', ') } : { ok: true };
  },
}];

// WIN-DESKTOP-UPDATE-CHECK-FAILED-OPENS-TERMINAL — first company customer practice recording: on Windows, pressing the
// Elanous menu line «Update check failed · Try again» opened a terminal window. Cause: electron-updater's NsisUpdater checks
// a downloaded installer's signer with `set "PSModulePath=" & chcp 65001 >NUL & powershell.exe …` through cmd
// (`shell: true`, no `windowsHide`) — a visible console from a GUI app. Contract: the retry line only checks again — the
// signer question goes through the hidden Authenticode check (features/updates → startDesktopAutoUpdater), never through
// the library's console default; a trusted signer clears the line, an untrusted one keeps it.
// Real parts: startDesktopAutoUpdater (apps/desktop/src/auto-update.ts) and the menu slot (features/updates). The fake
// updater stands in for NsisUpdater: its default verifyUpdateCodeSignature is the console path (counted), and a check that
// downloads an installer asks verifyUpdateCodeSignature exactly as NsisUpdater.verifySignature does.
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDesktopAutoUpdater, type AutoUpdaterLike } from '../../../../apps/desktop/src/auto-update.js';
import { UPDATE_CHECK_FAILED_LABEL, updateStatusMenuItems } from '../../../../apps/desktop/src/features/updates/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PUBLISHER = 'Elanvital Inc.';
const OFFLINE = 'net::ERR_INTERNET_DISCONNECTED';

interface Outcome { readonly before: string[]; readonly after: string[]; readonly consoles: number; readonly hiddenChecks: number; readonly checks: number }

async function retryOnce(signer: string): Promise<Outcome> {
  let checks = 0;
  let consoles = 0;
  let hiddenChecks = 0;
  const emitter = new EventEmitter();
  const updater = Object.assign(emitter, {
    autoDownload: false, autoInstallOnAppQuit: false, allowPrerelease: true, logger: null,
    setFeedURL() {},
    // NsisUpdater's default: cmd + powershell with shell:true and no windowsHide — a console window on screen.
    verifyUpdateCodeSignature: async (_publishers: string[], _file: string): Promise<string | null> => { consoles += 1; return null; },
    async checkForUpdates() {
      checks += 1;
      if (checks === 1) throw new Error(OFFLINE);
      // The retry finds a newer installer; NsisUpdater asks the signer question before it accepts the download.
      const reason = await updater.verifyUpdateCodeSignature([PUBLISHER], 'C:\\Users\\p\\AppData\\Local\\elanous-updater\\pending\\Elanous-Setup-0.4.19.exe');
      if (reason) throw new Error(`New version 0.4.19 is not signed by the application owner: ${reason}`);
      return null; // trusted · nothing staged in this scene (install is its own scenes)
    },
    quitAndInstall() {},
  });
  const userDataDir = mkdtempSync(join(tmpdir(), 'win-update-retry-'));
  try {
    const handle = startDesktopAutoUpdater({
      platform: 'win32', currentVersion: '0.4.18', isPackaged: true, userDataDir,
      updater: updater as unknown as AutoUpdaterLike,
      feed: 'https://downloads.example.invalid/win/',
      verifySigner: async () => { hiddenChecks += 1; return { valid: true, publisher: signer, reason: 'Valid' }; },
      log: () => {}, warn: () => {},
      setIntervalImpl: () => ({ unref() {} } as unknown as ReturnType<typeof setInterval>),
      clearIntervalImpl: () => {},
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const menu = () => updateStatusMenuItems(handle.getCheckStatus(), () => { void handle.checkNow(); });
    const first = menu();
    const before = first.map(item => String(item.label ?? ''));
    // The person presses the line (Electron calls click with menuItem, window, event).
    (first[0]?.click as ((...args: unknown[]) => void) | undefined)?.({}, undefined, {});
    await new Promise(resolve => setTimeout(resolve, 10));
    const after = menu().map(item => String(item.label ?? ''));
    handle.stop();
    return { before, after, consoles, hiddenChecks, checks };
  } finally {
    rmSync(userDataDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-DESKTOP-UPDATE-CHECK-FAILED-OPENS-TERMINAL',
    title: 'Windows «Update check failed · Try again» only checks again — no console window (hidden signer check)',
    async run(ctx) {
      const cases = [
        { name: 'retry · trusted signer', signer: PUBLISHER, after: [] as string[] },
        { name: 'retry · other signer', signer: 'Someone Else LLC', after: [UPDATE_CHECK_FAILED_LABEL] },
      ];
      for (const expected of cases) {
        const got = await retryOnce(expected.signer);
        ctx.recorder.event('desktop.update-retry', { case: expected.name, ...got });
        const wrong = JSON.stringify(got.before) !== JSON.stringify([UPDATE_CHECK_FAILED_LABEL])
          || JSON.stringify(got.after) !== JSON.stringify(expected.after)
          || got.consoles !== 0 || got.hiddenChecks !== 1 || got.checks !== 2;
        if (wrong) {
          const reason = `${expected.name}: before=${JSON.stringify(got.before)} after=${JSON.stringify(got.after)} consoles=${got.consoles} hiddenChecks=${got.hiddenChecks} checks=${got.checks}`;
          return simWorldFailure(reason, reason);
        }
      }
      return { ok: true };
    },
  },
];

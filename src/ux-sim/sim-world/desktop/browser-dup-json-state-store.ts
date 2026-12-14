import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { BookmarkStore } from '../../../../apps/desktop/src/browser-bookmarks.js';
import { HistoryStore, PinnedStore, ZoomStore } from '../../../../apps/desktop/src/browser-chrome.js';
import { ExtensionList } from '../../../../apps/desktop/src/browser-extensions.js';
import { OtpConsent } from '../../../../apps/desktop/src/browser-otp.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { PopoutStateStore } from '../../../../apps/desktop/src/browser-popout.js';
import { writeBrowserJson } from '../../../../apps/desktop/src/browser-state-store.js';
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig, toolbarOf } from './fake-desktop-browser.js';

const browserSource = new URL('../../../../apps/desktop/src/', import.meta.url);

function renameOwners(): string[] {
  return readdirSync(browserSource)
    .filter((name) => /^browser.*\.ts$/.test(name) && !name.endsWith('.test.ts'))
    .filter((name) => /\brenameSync\b/.test(readFileSync(new URL(name, browserSource), 'utf8')))
    .sort();
}

function failedRenameSource(path: string): string | undefined {
  try {
    writeBrowserJson(path, { changed: true });
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure.syscall === 'rename') return failure.path;
    throw error;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-DUP-JSON-STATE-STORE',
  title: 'Browser stores persist through a single atomic JSON writer',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (!isDeepStrictEqual(actual, expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    };
    const home = join(ctx.universeRoot, 'home');
    const stateDir = join(home, '.elanous', 'desktop');
    mkdirSync(stateDir, { recursive: true });
    const policy = desktopBrowserPolicy();
    const zoom = ZoomStore.at(home, policy.chrome.zoomFile);
    const stale = `${zoom.path}.tmp`;
    writeFileSync(stale, 'stale');

    const url = `https://seed-${ctx.seed}.example/guide`;
    const r = rig(home);
    const command = (action: string) =>
      toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, `elanous-browser://${action}`);
    r.pane.openForPerson(url);
    const mod = process.platform === 'darwin' ? { meta: true } : { control: true };
    r.views[1]!.webContents.press({ key: '=', ...mod });
    command('bookmark');
    command('bookmark');
    command('tabpin?u=0');
    r.pane.popOut();
    const bounds = { x: 120, y: 90, width: 1000, height: 700 };
    r.windows[0]!.bounds = bounds;
    r.windows[0]!.close();

    const restarted = rig(home);
    restarted.pane.openForPerson(url);
    check('restarted pane restores site zoom', restarted.views[1]!.webContents.zoomLevel, policy.chrome.zoomStep);
    check('history contains the person navigation once', HistoryStore.at(home, policy.chrome.historyFile, policy.chrome.historyMax).list().map((entry) => entry.url), [url]);
    check('bookmark command deduplicates on disk', BookmarkStore.at(home, policy.pane.partition).list().map((entry) => entry.url), [url]);
    check('pin command persists the address', PinnedStore.at(home, policy.chrome.pinnedFile).read(), [url]);
    check('closing the pop-out remembers its bounds', PopoutStateStore.at(home, policy.popout.stateFile).read(), { bounds });
    const tabs = lastToolbarState(restarted, 'tabs') as Array<{ url: string; pinned: boolean }> | undefined;
    check('restarted pane restores a pinned tab', tabs?.some((tab) => tab.pinned && tab.url === url), true);

    const extension = { path: '/example-extension', name: 'Example Extension', version: '1', source: 'folder' as const, enabled: true, at: ctx.seed };
    const extensions = ExtensionList.at(home, policy.extensions, 'default');
    check('writing the extension list succeeds', extensions.put(extension), true);
    check('fresh extension list reads the entry', new ExtensionList(extensions.path).list(), [extension]);

    const otpPath = join(stateDir, policy.otpAutofill.consentFile);
    new OtpConsent(otpPath, () => new Date(0)).record(true);
    check('fresh OTP consent reads the saved decision', new OtpConsent(otpPath).decision(), 'allow');
    const files = readdirSync(stateDir).filter((name) => name.endsWith('.json')).sort();
    check('all seven stores persisted JSON', files.length, 7);
    if (process.platform !== 'win32') {
      check('all seven JSON files have mode 0600',
        files.filter((name) => (statSync(join(stateDir, name)).mode & 0o777) !== 0o600), []);
    }
    check('a stale fixed-name temporary file is untouched', readFileSync(stale, 'utf8'), 'stale');

    const blocked = join(stateDir, 'blocked.json');
    mkdirSync(blocked);
    const sentinel = join(blocked, 'sentinel');
    writeFileSync(sentinel, 'keep');
    const first = failedRenameSource(blocked);
    const second = failedRenameSource(blocked);
    check('failed replacements use distinct temporary paths', Boolean(first && second && first !== second), true);
    check('failed replacements preserve the destination', readFileSync(sentinel, 'utf8'), 'keep');
    const blockedExtensions = new ExtensionList(blocked);
    check('extension write reports failure', blockedExtensions.put(extension), false);
    check('extension failure keeps its in-memory list', blockedExtensions.list(), []);
    check('only the pre-existing temporary file remains', readdirSync(stateDir).filter((name) => name.endsWith('.tmp')), [`${policy.chrome.zoomFile}.tmp`]);
    check('only the shared store owns production browser renames', renameOwners(), ['browser-state-store.ts']);

    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}];

// Synthetic manifest → real folder installer, persistence and menu. No ad-blocking claim.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { extensionList, extensionsMenuTemplate, installExtensionFolder, loadOne } from '../../../../apps/desktop/src/browser-pane-extensions.js';
import type { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import type { SimWorldScenario } from '../types.js';

function scenario(id: string, edge?: 'cancel' | 'error'): SimWorldScenario { return {
  id,
  title: `DNR permission approval and polyfill warning: ${edge ?? 'approved'} installation`,
  async run(ctx) {
    const policy = desktopBrowserPolicy();
    const first = policy.extensions.allow[0]!;
    const folder = join(ctx.universeRoot, 'extension');
    mkdirSync(folder, { recursive: true });
    // API names are protocol identifiers; extension identity comes from policy.
    const permissions = ['declarativeNetRequest', 'declarativeNetRequestWithHostAccess', 'declarativeNetRequestFeedback'];
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
      manifest_version: 3, name: first.name, version: '1.0', permissions,
    }));
    const logs: string[] = [];
    const loads: string[] = [];
    const dialogs: Array<{ detail?: string; buttons: string[] }> = [];
    let answer!: (value: { response: number }) => void;
    let reject!: (error: Error) => void;
    // Electron's dialog and loader are synthetic; installer, loadOne and persistence are real.
    const pane = {
      electron: { dialog: { showMessageBox: (_parent: unknown, options: { detail?: string; buttons: string[] }) => {
        dialogs.push(options);
        return new Promise<{ response: number }>((resolve, fail) => { answer = resolve; reject = fail; });
      } } },
      dialogParent: () => null,
      home: ctx.universeRoot, policy, extensionProfile: 'default', loadedExtensions: new Map(),
      extensionsSession: { extensions: { async loadExtension(path: string) {
        loads.push(path);
        const manifest = JSON.parse(readFileSync(join(path, 'manifest.json'), 'utf8'));
        return { id: first.id, name: manifest.name, path };
      } } },
      log: (line: string) => logs.push(line),
      builtinExtensionPath: () => null, chromeTarget: () => null,
      loadOne, extensionList,
    } as unknown as BrowserPane;
    const failures: string[] = [];
    const check = (name: string, pass: boolean) => {
      ctx.recorder.event('desktop.check', { name, pass });
      if (!pass) failures.push(name);
    };
    const beginReview = (requested: string[]) => {
      const before = dialogs.length;
      const pending = installExtensionFolder.call(pane, folder, 'folder');
      check('one review opens before installation', dialogs.length === before + 1);
      check('review lists the requested permissions', requested.every((p) => dialogs.at(-1)?.detail?.includes(p)));
      check('review offers explicit installation approval', dialogs.at(-1)?.buttons[1] === 'Install Extension');
      return pending;
    };
    let installation = beginReview(permissions);
    check('pending approval loads and persists nothing', loads.length === 0 && extensionList.call(pane).list().length === 0);
    if (edge) {
      if (edge === 'error') reject(new Error('synthetic dialog unavailable'));
      else answer({ response: 0 });
      const refused = await installation;
      check('failed review refuses installation', !refused.ok && refused.note.includes(edge === 'cancel' ? 'cancelled' : 'nothing was added'));
      check('failed review loads and persists nothing', loads.length === 0 && extensionList.call(pane).list().length === 0);
      check('failed review removes staged copy', readdirSync(join(ctx.universeRoot, '.elanous', 'desktop', policy.extensions.storeDir)).length === 0);
      installation = beginReview(permissions);
      check('retry waits for fresh approval', loads.length === 0 && extensionList.call(pane).list().length === 0);
    }
    answer({ response: 1 });
    const result = await installation;
    const rows = extensionsMenuTemplate.call(pane);
    const labels = rows.flatMap((r) => r.submenu?.map((s) => s.label ?? '') ?? []);
    check('installation and persistence succeed', result.ok && extensionList.call(pane).list().length === 1 && logs.some((l) => l.includes('extension loaded')));
    for (const permission of permissions) {
      check(`${permission} has an actionable install warning`, result.note.includes(`${permission} (Ad blocking is unverified`) && result.note.includes('polyfill is a candidate, not installed'));
      check(`${permission} remains visible in the menu`, labels.some((l) => l.startsWith(`${permission} — not available here`) && l.includes('polyfill is a candidate, not installed')));
    }
    // A supported API must not inherit the fallback warning.
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: first.name, version: '1.1', permissions: ['storage'] }));
    const supportedInstallation = beginReview(['storage']);
    answer({ response: 1 });
    const supported = await supportedInstallation;
    check('supported permissions have no polyfill warning', supported.ok && !supported.note.includes('polyfill'));
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}; }

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario('GOAL-BROWSER-EXT-UBLOCK-LITE-DNR-PROOF'),
  scenario('GOAL-BROWSER-EXT-UBLOCK-LITE-DNR-V2-PROOF'),
  scenario('GOAL-BROWSER-EXT-UBLOCK-LITE-DNR-V2-CANCEL-RETRY', 'cancel'),
  scenario('GOAL-BROWSER-EXT-UBLOCK-LITE-DNR-V2-DIALOG-ERROR-RETRY', 'error'),
];

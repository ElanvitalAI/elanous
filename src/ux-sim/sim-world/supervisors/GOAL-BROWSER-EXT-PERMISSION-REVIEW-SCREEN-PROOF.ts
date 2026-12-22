import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { rig } from '../desktop/fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-EXT-PERMISSION-REVIEW-SCREEN-PROOF',
  title: 'Review risky extension permissions once before install; cancel leaves nothing installed',
  async run(ctx) {
    try {
      for (const decision of ['confirm', 'cancel', 'error'] as const) {
        const home = join(ctx.universeRoot, decision);
        const folder = join(home, 'fixture');
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
          manifest_version: 3, name: 'Review Fixture', version: '1',
          permissions: ['webRequest', 'scripting', 'cookies', 'storage'], host_permissions: ['<all_urls>'],
        }));
        let answer!: (value: { response: number }) => void;
        let reject!: (reason: Error) => void;
        const pending = new Promise<{ response: number }>((resolve, fail) => { answer = resolve; reject = fail; });
        const dialogs: Array<{ type?: string; message: string; detail?: string; buttons: string[]; defaultId?: number; cancelId?: number }> = [];
        const r = rig(home, { showMessageBox: async (_window, options) => { dialogs.push(options); return pending; } });
        const loads: string[] = [];
        r.pane['extensionsSession'] = { extensions: {
          loadExtension: async (path: string) => {
            loads.push(path);
            return { id: 'fixture', name: 'Review Fixture', version: '1', path };
          },
          removeExtension() {},
        } } as never;
        const installation = r.pane.installExtensionFolder(folder, 'folder');
        assert.equal(dialogs.length, 1, 'one review per installation');
        assert.equal(dialogs[0]!.type, 'warning');
        assert.equal(dialogs[0]!.message, 'Review permissions for Review Fixture');
        assert.match(dialogs[0]!.detail!, /HIGH-RISK PERMISSIONS: webRequest, scripting, cookies, <all_urls>/);
        assert.match(dialogs[0]!.detail!, /Other requested permissions: storage/);
        assert.deepEqual(dialogs[0]!.buttons, ['Cancel', 'Install Extension']);
        assert.equal(dialogs[0]!.defaultId, 0);
        assert.equal(dialogs[0]!.cancelId, 0);
        assert.deepEqual(loads, [], 'no extension code runs before confirmation');
        assert.deepEqual(r.pane['extensionList']().list(), []);
        if (decision === 'error') reject(new Error('dialog unavailable'));
        else answer({ response: decision === 'confirm' ? 1 : 0 });
        const result = await installation;
        assert.equal(result.ok, decision === 'confirm');
        assert.equal(dialogs.length, 1, 'no second confirmation');
        const entries = r.pane['extensionList']().list();
        assert.equal(entries.length, decision === 'confirm' ? 1 : 0);
        assert.equal(loads.length, decision === 'confirm' ? 1 : 0);
        const copies = readdirSync(join(home, '.elanous', 'desktop', r.pane['policy'].extensions.storeDir));
        assert.equal(copies.length, decision === 'confirm' ? 1 : 0, 'cancel/error removes staged copy');
        if (decision === 'confirm') {
          assert.equal(JSON.parse(readFileSync(join(loads[0]!, 'manifest.json'), 'utf8')).name, 'Review Fixture');
          assert.equal(entries[0]!.enabled, true);
        } else assert.match(result.note, decision === 'cancel' ? /cancelled/ : /nothing was added/);
        ctx.recorder.event('extension.permission-review', { decision, dialogs: dialogs.length, loaded: loads.length, saved: entries.length });
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: String(error), diff: String(error) };
    }
  },
}];

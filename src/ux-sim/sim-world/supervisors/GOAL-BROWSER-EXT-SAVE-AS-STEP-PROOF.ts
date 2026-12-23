import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { CompanionHub } from '../../../browser-companion/hub.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import type { SimWorldScenario } from '../types.js';
import site from './fake-issuance.yaml';

const extension = join(import.meta.dir, '../../../../apps/browser-extension');
const { browserIdentity, createCompanion } = require(join(extension, 'core.js'));
const { POLICY } = require(join(extension, 'policy.js'));
const { bindSaveStepPanel } = require(join(extension, 'save-step-panel.js'));

// Synthetic Chrome events enter the shipped worker and sidepanel; persistence and wire are real.
// Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd): n/a; no child process.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-EXT-SAVE-AS-STEP-PROOF',
  title: 'Extension Save as step persists a navigation recipe row',
  async run({ universeRoot, recorder }) {
    const root = mkdtempSync(join(universeRoot, 'save-step-'));
    const hub = new CompanionHub({ home: root, port: 0, log: () => undefined });
    const { port, code } = hub.start();
    const tab = { id: 7, url: (site as { steps: { url: string }[] }).steps[0]!.url,
      title: 'Issuance page', groupId: 1, windowId: 1, active: true };
    const dom = new JSDOM(readFileSync(new URL('../../../../apps/browser-extension/sidepanel.html', import.meta.url), 'utf8'));
    const doc = dom.window.document;
    const element = (id: string) => doc.getElementById(id)!;
    const click = () => (element('save-step').onclick as unknown as () => Promise<void>)();
    const until = async (ready: () => boolean) => {
      for (let i = 0; !ready(); i++) {
        assert.ok(i < 100, 'panel settles');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    };
    let worker: (msg: unknown, sender: unknown, reply: (out: any) => void) => void;
    const noopEvent = { addListener() {}, removeListener() {} };
    const local: Record<string, unknown> = {};
    const chrome = {
      runtime: { getManifest: () => ({ version: '0' }),
        onMessage: { addListener: (fn: typeof worker) => { worker = fn; } },
        sendMessage: (msg: { cmd: string }) => msg.cmd === 'status' ? Promise.resolve() :
          new Promise<any>(resolve => worker(msg, {}, resolve)),
      },
      storage: { local: { get: async (key: string) => ({ [key]: local[key] }),
        set: async (value: object) => { Object.assign(local, value); } } },
      tabGroups: { query: async () => [{ id: 1, title: POLICY.groupTitle }] },
      tabs: { query: async (q: { groupId?: number }) => q.groupId === undefined || q.groupId === tab.groupId ? [tab] : [],
        get: async () => tab, onUpdated: noopEvent, onRemoved: noopEvent },
      debugger: { onDetach: noopEvent }, action: { onClicked: noopEvent },
    };
    let socket: WebSocket | undefined;
    class ExtSocket extends WebSocket {
      constructor(url: string) {
        super(url, { headers: { origin: 'chrome-extension://save-step-scene' } } as unknown as string[]);
        socket = this;
      }
    }
    const load = (name: string) => readFileSync(new URL(`../../../../apps/browser-extension/${name}`, import.meta.url), 'utf8')
      .replace(/^import .*;\n/gm, '');
    try {
      runInNewContext(load('service-worker.js'), { chrome, browserIdentity, createCompanion, POLICY: { ...POLICY, port },
        WebSocket: ExtSocket, navigator: { userAgent: '' } });
      await chrome.runtime.sendMessage({ cmd: 'pair', code } as any);
      for (let i = 0; ; i++) {
        const result = await chrome.runtime.sendMessage({ cmd: 'noop' });
        if (result.status.paired) break;
        assert.ok(i < 100, 'extension paired');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      // The panel registers a notification listener too; preserve the worker receiver.
      chrome.runtime.onMessage.addListener = () => {};
      runInNewContext(load('sidepanel.js'), { chrome, document: doc, bindSaveStepPanel, URL });
      await until(() => element('status').textContent!.startsWith('Connected'));
      await Promise.all([click(), click()]);
      assert.equal(element('save-step-status').textContent, 'Step saved.');
      assert.equal(element('recipes').children.length, 1);
      const ledger = new StepLedger(join(root, '.elanous'), parseWorldPolicy());
      const [row] = ledger.savedPageSteps();
      assert.equal(row?.schema, 'recipe@1');
      assert.deepEqual(row.steps, [{ verb: 'open', url: tab.url }]);
      assert.equal(row.source, 'person');
      assert.ok(element('recipes').children[0]!.textContent!.includes(tab.url));
      // A reopened panel reloads persisted rows without another save.
      runInNewContext(load('sidepanel.js'), { chrome, document: doc, bindSaveStepPanel, URL });
      element('recipes').textContent = '';
      await until(() => element('recipes').children.length === 1);
      tab.groupId = -1;
      await click();
      assert.match(element('save-step-status').textContent!, /not shared/);
      assert.equal(ledger.savedPageSteps().length, 1);
      assert.throws(() => ledger.savePageStep({ url: 'file:///private', title: '' }));
      recorder.event('browser.extension.recipe.saved', { rows: 1, refusedUnshared: true });
      return { ok: true };
    } finally {
      dom.window.close();
      socket?.close();
      hub.stop();
      rmSync(root, { recursive: true, force: true });
    }
  },
}];

import { mkdirSync } from 'node:fs';
import facts from '../../worlds/browser-fleet-facts.yaml';
import { simWorldScenarios as untrusted } from './browser-page-untrusted-next.js';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { ExtensionList } from '../../../../apps/desktop/src/browser-extensions.js';
import type { PaneSession } from '../../../../apps/desktop/src/browser-pane-types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-AGENT-PROFILE-ISOLATION-DEFAULT',
  title: 'Agent profiles start without user cookies and load only the bundled extension',
  async run(ctx) {
    const { universeRoot, recorder, seed } = ctx;
    const policy = desktopBrowserPolicy();
    const userExtension = join(universeRoot, 'user-extension');
    ExtensionList.at(universeRoot, policy.extensions, 'default').put({
      path: userExtension, name: 'User extension', version: '1', source: 'folder', enabled: true, at: seed,
    });
    const sessions = new Map<string, PaneSession & { loaded: string[]; jar: string[] }>();
    const session = (partition: string) => {
      let found = sessions.get(partition);
      if (!found) {
        const loaded: string[] = [], jar = partition === policy.pane.partition ? ['user-cookie'] : [];
        found = { loaded, jar, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {},
          extensions: {
            async loadExtension(path) { loaded.push(path); return { id: path, name: path, version: '1', path }; },
            removeExtension() {},
          },
        };
        sessions.set(partition, found);
      }
      return found;
    };
    const { electron, win } = browserWindowRig({ home: universeRoot });
    const pages: Array<{ wc: FakeWc; partition: string }> = [];
    electron.session.fromPartition = session;
    electron.WebContentsView = class {
      webContents = new FakeWc();
      constructor(options: { webPreferences: { partition?: string } }) {
        const partition = options.webPreferences.partition;
        if (partition) {
          Object.defineProperty(this.webContents, 'session', { value: session(partition) });
          pages.push({ wc: this.webContents, partition });
        }
      }
      setBounds() {}
    } as unknown as typeof electron.WebContentsView;
    const logs: string[] = [];
    const pane = new BrowserPane(win, electron, line => logs.push(line), universeRoot);
    const url = facts.document_origin;
    try {
      pane.show();
      await pane.bridgeStep('open', { url });
      await pane.bridgeStep('open', { url, spaceMember: `worker-${seed}` });
      const human = pages.find(p => p.partition === policy.pane.partition)!;
      const agents = pages.filter(p => p.partition !== policy.pane.partition);
      assert.ok(human, 'Human profile must remain available');
      assert.equal(agents.length, 2, 'Both agent spaces must use separate profiles');
      assert.notEqual(agents[0]!.partition, agents[1]!.partition);
      const builtin = pane['builtinExtensionPath']();
      assert.ok(builtin, 'Bundled extension fixture must exist');
      for (const agent of agents) {
        assert.deepEqual(session(agent.partition).jar, [], 'No user cookies in agent session');
        assert.deepEqual(session(agent.partition).loaded, [builtin], 'Agent extension list must contain only ours');
      }
      assert.ok(session(human.partition).loaded.includes(userExtension), 'User extensions still load in human profile');
      assert.deepEqual(session(human.partition).jar, ['user-cookie']);
      // A later user installation must still target the human session, not the last agent opened.
      await pane['loadOne'](join(universeRoot, 'later-user-extension'), 'folder');
      assert.deepEqual(session(agents[0]!.partition).loaded, [builtin]);
      await pane.bridgeStep('handoff', { note: 'Sign in in the isolated profile' });
      const popup = agents[0]!.wc.openHandler?.({ url, disposition: 'new-window' }) as
        { action: string; overrideBrowserWindowOptions?: { webPreferences: { partition: string } } };
      assert.equal(popup.action, 'allow');
      assert.equal(popup.overrideBrowserWindowOptions?.webPreferences.partition, agents[0]!.partition);
      assert.equal(pane['partitionForSpace']('agent'), agents[0]!.partition, 'Handoff preserves agent profile');
      const next = new BrowserPane(win, electron, () => {}, universeRoot);
      assert.notEqual(next['partitionForSpace']('agent'), agents[0]!.partition, 'A new run starts fresh');
      next.stopBridge();
      assert.ok(logs.some(line => line.includes('isolated=true')));
      recorder.event('browser.profile-isolation', { userCookies: 0, userExtensions: 0, builtinOnly: true,
        lifecycle: 'setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a; no child process changes' });
      pane.stopBridge();
      const safetyRoot = join(universeRoot, 'untrusted');
      mkdirSync(safetyRoot);
      return await untrusted[0]!.run({ ...ctx, universeRoot: safetyRoot });
    } catch (error) {
      if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
      throw error;
    } finally { pane.stopBridge(); }
  },
}];

// Done-when: Opening the agent tab leaves the person's tab unnavigated and unattached.
// Done-when: A login or 2FA wall hands the agent tab to the person and blocks agent reads, writes and early takeover.
// Done-when: After Done and explicit takeover, the agent snapshots the same tab without reopening it.
import { BrowserPane, type BrowserPaneElectron, type BrowserPaneWindow } from '../../../../apps/desktop/src/browser-pane.js';
import { BrowserActionError, type Cdp } from '../../../browser-shared/browser-agent-actions.js';
import type { SimWorldScenario } from '../types.js';

type Listener = (...args: any[]) => void;
class FakeWebContents {
  url = 'about:blank';
  loads: string[] = [];
  attached = false;
  wall = { passwordFields: 0, otpFields: 0, frameUrls: [] as string[] };
  listeners = new Map<string, Listener[]>();
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} };
  readonly session = {};
  readonly debugger = {
    isAttached: () => this.attached,
    attach: () => { this.attached = true; },
    sendCommand: (async (method, params) => {
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) {
        return { result: { value: { ...this.wall, url: this.url } } };
      }
      if (method === 'Accessibility.getFullAXTree') return { nodes: [{ nodeId: String(this.loads.length), role: { value: 'heading' }, name: { value: 'Account' } }] };
      return {};
    }) satisfies Cdp as Cdp,
    on() {},
  };
  async loadURL(url: string) { this.url = url; this.loads.push(url); }
  async loadFile() {}
  getURL() { return this.url; }
  getTitle() { return 'Account'; }
  isLoading() { return false; }
  stop() {}
  reload() {}
  focus() {}
  async executeJavaScript() { return true; }
  setWindowOpenHandler() {}
  on(event: string, listener: Listener) { this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]); }
  once(event: string, listener: Listener) { this.on(event, listener); }
  removeListener() {}
  isDestroyed() { return false; }
  emit(event: string, ...args: unknown[]) { for (const listener of this.listeners.get(event) ?? []) listener(...args); }
}

export function browserSpacesRig(home: string) {
  const views: FakeWebContents[] = [];
  const electron = {
    WebContentsView: class { webContents = new FakeWebContents(); constructor() { views.push(this.webContents); } setBounds() {} },
    View: class { addChildView() {} removeChildView() {} setBounds() {} setBackgroundColor() {} },
    session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} }) },
    clipboard: { writeText() {} }, shell: { showItemInFolder() {} },
    dialog: { showMessageBox: async () => ({ response: 2 }) },
  } as unknown as BrowserPaneElectron;
  const win = {
    webContents: { executeJavaScript: async () => true },
    contentView: { addChildView() {}, removeChildView() {}, setBounds() {} },
    setContentView() {}, getContentSize: () => [1200, 800], on() {}, isDestroyed: () => false,
  } as unknown as BrowserPaneWindow;
  const vault = { has: async () => ({ username: false, password: false }), read: async () => ({}) };
  return { pane: new BrowserPane(win, electron, () => {}, home, undefined, vault), views };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try { await promise; return 'none'; } catch (err) { return err instanceof BrowserActionError ? err.code : String(err); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-SPACES-HANDOFF',
  title: 'Browser ownership and same-tab human authentication handoff',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const isolated = browserSpacesRig(ctx.universeRoot);
    isolated.pane.show(false);
    await isolated.pane.agentAction('open', { url: 'https://shop.example/' });
    check('separate spaces', { humanLoads: isolated.views[1]!.loads, humanAttached: isolated.views[1]!.attached, agentLoads: isolated.views[2]!.loads },
      { humanLoads: ['about:blank'], humanAttached: false, agentLoads: ['https://shop.example/'] });

    for (const reason of ['login', '2fa'] as const) {
      const { pane, views } = browserSpacesRig(ctx.universeRoot);
      const opening = pane.agentAction('open', { url: 'https://account.example/' });
      const tab = views[1]!;
      tab.wall = { passwordFields: reason === 'login' ? 1 : 0, otpFields: reason === '2fa' ? 1 : 0, frameUrls: [] };
      const opened = await opening;
      const handoff = opened.handoff as { mode: string; reason: string };
      const blocked = [];
      for (const action of ['snapshot', 'click', 'type', 'takeover'] as const) {
        blocked.push(await refusal(pane.agentAction(action, { selector: 'a', text: 'x' })));
      }
      check(`${reason} handoff`, { mode: handoff?.mode, reason: handoff?.reason, blocked },
        { mode: 'handed-off', reason, blocked: ['handed-off', 'handed-off', 'handed-off', 'handed-off'] });
      // Inject a rejected human login/OTP: the wall remains, and no Done is emitted.
      // These are real pane actions, not a simulated policy result.
      const failedAuth = [];
      for (const action of ['open', 'snapshot', 'click', 'type', 'evaluate', 'fill', 'takeover'] as const) {
        failedAuth.push(await refusal(pane.agentAction(action, { url: 'https://account.example/private', selector: 'a', text: 'x', expression: 'document.title' })));
      }
      check(`${reason} rejected authentication blocks progression`, { blocked: failedAuth, loads: tab.loads },
        { blocked: Array(7).fill('handed-off'), loads: ['https://account.example/'] });
      // A mistaken Done is not proof of authentication. Probe the actual takeover path
      // separately so its failure cannot be concealed by the successful recovery below.
      const premature = browserSpacesRig(ctx.universeRoot);
      const pending = premature.pane.agentAction('open', { url: 'https://account.example/' });
      premature.views[1]!.wall = { ...tab.wall };
      await pending;
      premature.views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
      const earlyTakeover = await refusal(premature.pane.agentAction('takeover', {}));
      const earlyRead = await refusal(premature.pane.agentAction('snapshot', {}));
      check(`${reason} premature Done cannot bypass failed authentication`, { earlyTakeover, earlyRead },
        { earlyTakeover: 'handed-off', earlyRead: 'handed-off' });
      tab.wall = { passwordFields: 0, otpFields: 0, frameUrls: [] };
      views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
      const beforeTakeover = await refusal(pane.agentAction('snapshot', {}));
      const takeover = await pane.agentAction('takeover', {});
      const snapshot = await pane.agentAction('snapshot', {});
      check(`${reason} same-tab resume`, { beforeTakeover, mode: (takeover.handoff as { mode: string }).mode, snapshot: snapshot.snapshot, sameTab: views[1] === tab, loads: tab.loads },
        { beforeTakeover: 'takeover-required', mode: 'agent', snapshot: 'heading "Account"', sameTab: true, loads: ['https://account.example/'] });
    }
    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];

// Done-when: The desktop app fills the saved username and password into the current HTTPS site's fields.
// Done-when: Agent-visible results and desktop logs contain neither credential value.
// Done-when: Always-allow consent is persisted only for the approved site; another site asks again.
// Done-when: Denying consent hands the tab to the person without reading or filling credentials.
import { Command } from 'commander';
import { BrowserPane, type BrowserPaneElectron, type BrowserPaneWindow } from '../../../../apps/desktop/src/browser-pane.js';
import { defaultSiteVault, SiteConsent } from '../../../../apps/desktop/src/browser-site-credentials.js';
import { registerSecretSiteCommand } from '../../../cli/secret-site-cli.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic vault and Electron/CDP device: no actual credential or network access.
class FakePage {
  url = 'about:blank';
  attached = false;
  fills: Array<[string, string]> = [];
  readonly session = {};
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {} };
  readonly debugger = {
    isAttached: () => this.attached,
    attach: () => { this.attached = true; },
    on: () => undefined,
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 77 };
      if (method === 'Runtime.evaluate' && params?.returnByValue === false) return { result: { type: 'object', subtype: 'node', objectId: 'password' } };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('input[type=password]')) return { result: { value: { passwordFields: 0, otpFields: 0, frameUrls: [], url: this.url } } };
      if (method === 'Runtime.callFunctionOn') {
        const fn = String(params?.functionDeclaration);
        if (fn.includes('location.hostname')) return { result: { value: new URL(this.url).hostname } };
        if (fn.includes('compareDocumentPosition')) return { result: { type: 'object', subtype: 'node', objectId: 'username' } };
        if (Array.isArray(params?.arguments)) this.fills.push([String(params?.objectId), String(params.arguments[0]?.value)]);
        return { result: { value: true } };
      }
      return {};
    },
  };
  async loadURL(url: string) { this.url = url; }
  async loadFile() {}
  getURL() { return this.url; }
  getTitle() { return 'Sign in'; }
  isLoading() { return false; }
  stop() {} reload() {} focus() {}
  async executeJavaScript() { return true; }
  setWindowOpenHandler() {} on() {} once() {} removeListener() {}
  isDestroyed() { return false; }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-SECRET-INJECT',
  title: 'Site-approved credentials reach browser fields without disclosure to agents',
  async run(ctx) {
    const pages: FakePage[] = [];
    const logs: string[] = [];
    const dialogs: string[] = [];
    const reads: string[] = [];
    const values: Record<string, string> = {
      'site:login.example:username': 'sim-user', 'site:login.example:password': 'sim-password',
      'site:other.example:username': 'other-user', 'site:other.example:password': 'other-password',
    };
    const vault = defaultSiteVault(8000, async (args) => {
      const lines: string[] = [];
      const program = new Command().exitOverride();
      registerSecretSiteCommand(program.command('secret'), {
        isStdoutTTY: () => false, initializeBackend: () => undefined,
        getSecret: async (id) => { reads.push(id); return values[id]; },
        listSecrets: async () => Object.keys(values),
        output: { log: (line) => lines.push(line), error: (line) => { throw new Error(line); } },
        setExitCode: () => undefined,
      });
      await program.parseAsync(['node', 'elanous', ...args]);
      return lines.join('\n');
    });
    const electron = {
      WebContentsView: class { webContents = new FakePage(); constructor() { pages.push(this.webContents); } setBounds() {} },
      View: class { addChildView() {} removeChildView() {} setBounds() {} setBackgroundColor() {} },
      session: { fromPartition: () => ({ setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, on() {} }) },
      clipboard: { writeText() {} }, shell: { showItemInFolder() {} },
      dialog: { showMessageBox: async (_w: unknown, o: { message: string }) => { dialogs.push(o.message); return { response: dialogs.length === 1 ? 1 : 2 }; } },
    } as unknown as BrowserPaneElectron;
    const win = {
      webContents: { executeJavaScript: async () => true },
      contentView: { addChildView() {}, removeChildView() {}, setBounds() {} },
      setContentView() {}, getContentSize: () => [1200, 800], on() {}, isDestroyed: () => false,
    } as unknown as BrowserPaneWindow;
    const pane = new BrowserPane(win, electron, (line) => logs.push(line), ctx.universeRoot, undefined, vault);
    const fail = (reason: string, observed: unknown) => ({ ok: false as const, reason, diff: `${reason}: ${JSON.stringify(observed)}` });
    await pane.agentAction('open', { url: 'https://login.example/signin' });
    const result = await pane.agentAction('fill', {});
    const fills = pages[1]!.fills;
    ctx.recorder.event('credential-fill', { filled: result.filled, fields: result.fields, fillCount: fills.length });
    if (JSON.stringify(fills) !== JSON.stringify([['username', 'sim-user'], ['password', 'sim-password']]) || result.filled !== true) return fail('saved credentials were not filled into both fields', { fillCount: fills.length, filled: result.filled });
    const visible = JSON.stringify({ result, logs });
    if (visible.includes('sim-user') || visible.includes('sim-password')) return fail('credential values reached the agent result or desktop logs', 'redacted');
    ctx.recorder.event('agent-output', { credentialsExposed: false });
    await pane.agentAction('fill', {});
    const consent = SiteConsent.at(ctx.universeRoot, 'browser-site-consent.json');
    if (dialogs.length !== 1 || consent.decision('login.example') !== 'allow' || consent.decision('other.example') !== 'ask') return fail('always-allow consent is not scoped to the approved site', { dialogs: dialogs.length, login: consent.decision('login.example'), other: consent.decision('other.example') });
    await pane.agentAction('open', { url: 'https://other.example/signin' });
    const beforeReads = reads.length;
    const beforeFills = fills.length;
    let denial = '';
    try { await pane.agentAction('fill', {}); } catch (error) { denial = String((error as { code?: string }).code); }
    const state = await pane.agentAction('state', {});
    ctx.recorder.event('consent-denied', { denial, reads: reads.length - beforeReads, fills: fills.length - beforeFills });
    if (Number(dialogs.length) !== 2 || denial !== 'consent-denied' || reads.length !== beforeReads || fills.length !== beforeFills || (state.handoff as { mode?: string } | undefined)?.mode !== 'handed-off') return fail('denied consent did not hand off without reading or filling', { dialogs: dialogs.length, denial, readDelta: reads.length - beforeReads, fillDelta: fills.length - beforeFills, handoff: state.handoff });
    return { ok: true };
  },
}];

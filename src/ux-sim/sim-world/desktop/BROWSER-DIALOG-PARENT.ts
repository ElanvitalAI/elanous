// BROWSER-DIALOG-PARENT — a question the browser asks the person shows its text and its buttons.
// 12-22 on a real Windows 11 PC: «Let the agent sign in?» came up empty with one OK button. Electron reads a first argument that is
// not one of its own windows as the dialog's options, and the pane passed its own wrapper object. OK also answered as the first
// button, «Allow once». The same parent serves the site permission, extension install, code and saved-session questions.
// 🔗 내부 문서 `BROWSER-COEVOLUTION` §(b)
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import type { BrowserPaneElectron } from '../../../../apps/desktop/src/browser-pane-types.js';
import { mainPaneWindow } from '../../../../apps/desktop/src/features/browser/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface Shown { message?: string; buttons?: string[]; onWindow: boolean }

/** Electron's own window class, as far as a dialog cares. */
class NativeWindow {
  readonly contentView = { addChildView() {}, removeChildView() {}, setBounds() {} };
  readonly webContents = { executeJavaScript: async () => true };
  setContentView(): void {}
  getContentSize(): [number, number] { return [1200, 800]; }
  on(): void {}
  isDestroyed(): boolean { return false; }
}

/** Electron 45 dialog.showMessageBox: (window, options) or (options); any object that is not a window is the options. */
function electronDialog(shown: Shown[]) {
  return { showMessageBox: async (first: unknown, second?: unknown) => {
    const isWindow = first === null || first === undefined || first instanceof NativeWindow;
    const options = (isWindow ? second : first) as { message?: string; buttons?: string[] };
    shown.push({ message: options.message, buttons: options.buttons, onWindow: first instanceof NativeWindow });
    return { response: 0 };
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-DIALOG-PARENT',
  title: 'The saved sign-in question shows its site and its three answers on the main window',
  async run(ctx) {
    const { electron } = browserWindowRig({ home: ctx.universeRoot });
    const shown: Shown[] = [];
    const host = new NativeWindow();
    type State = Parameters<typeof mainPaneWindow>[0];
    const state = { window: host, hostWindow: host } as unknown as State;
    const pane = new BrowserPane(mainPaneWindow(state, state.window!, state.hostWindow!),
      { ...electron, dialog: electronDialog(shown) } as unknown as BrowserPaneElectron, () => {}, ctx.universeRoot);
    const allowed = await pane['askConsent']('portal.example', { username: true, password: true });
    ctx.recorder.event('browser.dialog', { allowed, shown });
    const [question] = shown;
    if (question?.message !== 'Let the agent sign in to portal.example?' || question.buttons?.join('|') !== "Allow once|Always allow for portal.example|Don't allow") {
      return simWorldFailure(JSON.stringify(shown), 'The person got a question without its text or its answers');
    }
    if (!question.onWindow || !allowed) return simWorldFailure(JSON.stringify(shown), 'The question is not on the main window');
    return { ok: true };
  },
}];

import { parseAddress } from './address.js';
import type { ElsCore, ElsResult } from './core.js';
import { audit, authorize, inputExplicitlyDenied, type AllowRule, type Principal } from './control.js';

import { keyBytes } from './keys.js';
import { POPUP_WS } from './popup-workspace.js';

export type PopupTerminalRequest =
  | { readonly op: 'popup-terminal'; readonly action: 'send'; readonly pane: string; readonly text: string; readonly enter: boolean }
  | { readonly op: 'popup-terminal'; readonly action: 'keys'; readonly pane: string; readonly keys: readonly string[] }
  | { readonly op: 'popup-terminal'; readonly action: 'read'; readonly pane: string; readonly lines?: number }
  | { readonly op: 'popup-terminal'; readonly action: 'close' | 'focus'; readonly pane: string }
  | { readonly op: 'popup-terminal'; readonly action: 'take' | 'type'; readonly pane: string; readonly controller: string; readonly text?: string; readonly enter?: boolean };

export function popupPaneId(core: ElsCore, ref: string, host: string): string | undefined {
  const address = parseAddress(ref);
  const pane = address
    ? (!address.host || address.host === host ? core.locate(address.ws, address.tab, address.pane) : undefined)
    : core.paneExists(ref) === ref ? ref : undefined;
  return pane && core.workspaceOf(pane)?.name === POPUP_WS ? pane : undefined;
}

export async function operatePopupTerminal(
  core: ElsCore, request: PopupTerminalRequest, context: {
    host: string;
    stateDir: string;
    principal: Principal;
    owner: boolean;
    rules: () => readonly AllowRule[];
    native?: { classify: (text: string) => { dangerous: boolean; reason: string }; ask: (pane: string, text: string, reason: string) => Promise<boolean> };
    hide: (pane: string) => void;
    focus?: (pane: string) => ElsResult;
  },
): Promise<ElsResult> {
  const pane = typeof request.pane === 'string' ? popupPaneId(core, request.pane, context.host) : undefined;
  if (!pane) return { exitCode: 1, message: 'Popup terminal not found.' };
  const note = (result: string): void => audit(context.stateDir, {
    op: 'popup-terminal', action: request.action, principal: context.principal.id, pane, result,
  });
  const canType = (enter: boolean, nativeApproved: boolean): boolean => {
    const workspace = core.workspaceOf(pane);
    if (!workspace || workspace.name !== POPUP_WS) return false;
    const tab = core.tabOf(pane);
    const target = { workspace: workspace.id, pane, ...(tab ? { tab } : {}), shell: true };
    const rules = context.rules();
    if (inputExplicitlyDenied(rules, context.principal, target)) return false;
    if (!enter || nativeApproved) return true;
    const standing = rules.filter(rule => rule.pane === pane && rule.principal === context.principal.id
      && (rule.seat === undefined || rule.seat === context.principal.callerSeat));
    return authorize(standing, context.principal, target, 'input');
  };
  switch (request.action) {
    case 'read':
      if (request.lines !== undefined && (!Number.isSafeInteger(request.lines) || request.lines <= 0))
        return { exitCode: 2, message: 'Line count must be a positive integer.' };
      return core.readPopup(pane, request.lines);
    case 'close': {
      const done = core.close(pane);
      if (done.exitCode === 0) context.hide(pane);
      note(done.exitCode === 0 ? 'closed' : 'close failed');
      return done;
    }
    case 'send': {
      if (typeof request.enter !== 'boolean') return { exitCode: 2, message: 'Specify whether to press Enter.' };
      if (typeof request.text !== 'string') return { exitCode: 2, message: 'Terminal input must be text.' };
      const inputVersion = core.popupInputVersion(pane);
      let nativeApproved = false;
      if (request.enter && context.native) {
        const verdict = context.native.classify(request.text);
        nativeApproved = !verdict.dangerous || await context.native.ask(pane, request.text, verdict.reason);
        if (!nativeApproved) {
          note('command approval declined');
          return { exitCode: 1, message: 'Command was not approved.' };
        }
      }
      const done = await core.send(pane, request.text, {
        enter: request.enter, grant: () => canType(request.enter, nativeApproved), ...(nativeApproved ? { requireUnchanged: inputVersion } : {}),
      });
      note(done.exitCode === 0 ? (request.enter ? 'submitted' : 'prepared') : 'send refused');
      if (done.exitCode !== 0 || request.enter || !context.focus) return done;
      const focus = context.focus(pane);
      if (focus.exitCode === 0) return done;
      return { ...done, sent: true, focus: 'failed', reason: focus.message,
        message: `${done.message}\nWarning: popup focus failed: ${focus.message} Retry with els term focus <id> using the same popup ID.` };
    }
    case 'focus': {
      if (!canType(false, false)) return { exitCode: 1, message: 'Popup terminal focus denied.' };
      const focus = context.focus?.(pane) ?? { exitCode: 1, message: 'Popup terminal overlays are unavailable.' };
      note(focus.exitCode === 0 ? 'focus requested' : 'focus failed');
      return focus.exitCode === 0 ? { exitCode: 0, message: 'Popup terminal focus requested.' } : focus;
    }
    case 'keys': {
      if (!Array.isArray(request.keys) || !request.keys.length) return { exitCode: 2, message: 'Name at least one terminal key.' };
      const sequences = request.keys.map(key => {
        if (typeof key !== 'string') return undefined;
        if (key.toLowerCase() === 'ctrl+u') return '\x15';
        if (['esc', 'escape'].includes(key.toLowerCase())) return '\x1b';
        if (/^[\u0000-\u001f\u007f-\u009f]$/.test(key)) return undefined;
        return keyBytes(key);
      });
      if (sequences.some(key => key === undefined)) return { exitCode: 2, message: 'Unsupported terminal key.' };
      const bytes = sequences.join('');
      const enter = bytes.includes('\r');
      const done = await core.popupKeys(pane, bytes, () => canType(enter, false));
      note(done.exitCode === 0 ? 'keys delivered' : 'keys refused');
      return done;
    }
    case 'take':
    case 'type': {
      if (!context.owner || typeof request.controller !== 'string' || !/^Mobile:[a-f\d-]{36}$/i.test(request.controller))
        return { exitCode: 1, message: 'Terminal owner access is required.' };
      const done = request.action === 'take'
        ? core.takePopupInput(pane, request.controller)
        : core.typePopupInput(pane, request.controller, request.text, request.enter);
      note(done.exitCode === 0 ? request.action : 'input refused');
      return done;
    }
    default:
      return { exitCode: 2, message: 'Unknown popup terminal action.' };
  }
}

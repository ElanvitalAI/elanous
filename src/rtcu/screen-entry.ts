// Public-build stand-in for src/rtcu/screen-entry.ts (release/public-export.yaml `replace:`). Screen control needs the desktop
// app's own engine, which this build does not carry: every request reads as closed, exactly as the real file answers without it.
export const SCREEN_CLOSED_MESSAGE = 'Screen control is off on this computer.';
export const SCREEN_REMOTE_MESSAGE = 'Screen control is only available in the desktop app on this computer.';
export const SCREEN_STOP_MESSAGE = 'This build cannot stop screen control. Stop it with Stop in the Elanous tray menu.';

export interface ScreenEntryDeps { readonly [port: string]: unknown }
export interface ScreenEntryCallContext { readonly sessionId: string; readonly isLocalDesktop: boolean; readonly isOperator: boolean }
export interface ScreenEntryRefusal { readonly ok: false; readonly reason: 'closed' | 'unauthorized'; readonly message: string }
interface ScreenEntryRequest { readonly [field: string]: unknown }

export function createScreenEntryService(_deps: ScreenEntryDeps = {}) {
  const refuse = (ctx: ScreenEntryCallContext, message: string): ScreenEntryRefusal => !ctx.isLocalDesktop || !ctx.isOperator
    ? { ok: false, reason: 'unauthorized', message: SCREEN_REMOTE_MESSAGE } : { ok: false, reason: 'closed', message };
  return {
    prepare: async (ctx: ScreenEntryCallContext, _request: ScreenEntryRequest) => refuse(ctx, SCREEN_CLOSED_MESSAGE),
    run: async (ctx: ScreenEntryCallContext, _request: ScreenEntryRequest, _onProgress?: (line: string) => void) => refuse(ctx, SCREEN_CLOSED_MESSAGE),
    // Not «stopped»: nothing was.
    stop: (ctx: ScreenEntryCallContext) => refuse(ctx, SCREEN_STOP_MESSAGE),
  };
}

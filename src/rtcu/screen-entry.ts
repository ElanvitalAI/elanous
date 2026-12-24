// Public-build stand-in for src/rtcu/screen-entry.ts (release/public-export.yaml `replace:`). Screen control needs the desktop
// app's own engine, which this build does not carry: every request reads as closed, exactly as the real file answers without it.
export const SCREEN_CLOSED_MESSAGE = 'Screen control is off on this computer.';
export const SCREEN_REMOTE_MESSAGE = 'Screen control is only available in the desktop app on this computer.';
export const SCREEN_STOP_MESSAGE = 'This build cannot stop screen control. Stop it with Stop in the Elanous tray menu.';
export const SCREEN_STOP_ASKED = 'Asked it to stop. Not confirmed yet. If the screen still moves, press Stop in the Elanous tray menu.';

/** `stopApp` asks the running desktop app to end its own run; it answers stopped only after the run is gone, and unsure when nobody can say so. */
export interface ScreenEntryDeps { readonly stopApp?: () => Promise<{ stopped: boolean; unsure?: true }>; readonly [port: string]: unknown }
export interface ScreenEntryCallContext { readonly sessionId: string; readonly isLocalDesktop: boolean; readonly isOperator: boolean }
export interface ScreenEntryRefusal { readonly ok: false; readonly reason: 'closed' | 'unauthorized'; readonly message: string }
interface ScreenEntryRequest { readonly [field: string]: unknown }

export function createScreenEntryService(deps: ScreenEntryDeps = {}) {
  const refuse = (ctx: ScreenEntryCallContext, message: string): ScreenEntryRefusal => !ctx.isLocalDesktop || !ctx.isOperator
    ? { ok: false, reason: 'unauthorized', message: SCREEN_REMOTE_MESSAGE } : { ok: false, reason: 'closed', message };
  return {
    prepare: async (ctx: ScreenEntryCallContext, _request: ScreenEntryRequest) => refuse(ctx, SCREEN_CLOSED_MESSAGE),
    run: async (ctx: ScreenEntryCallContext, _request: ScreenEntryRequest, _onProgress?: (line: string) => void) => refuse(ctx, SCREEN_CLOSED_MESSAGE),
    // «Stopped» only when the desktop app says its run ended.
    stop: async (ctx: ScreenEntryCallContext) => {
      const allowed = ctx.isLocalDesktop && ctx.isOperator;
      const answer = allowed ? await deps.stopApp?.().catch(() => ({ stopped: false, unsure: true as const })) : undefined;
      return answer?.stopped === true ? { ok: true as const, stopped: true, message: 'Stopped.' } : refuse(ctx, answer?.unsure ? SCREEN_STOP_ASKED : SCREEN_STOP_MESSAGE);
    },
  };
}

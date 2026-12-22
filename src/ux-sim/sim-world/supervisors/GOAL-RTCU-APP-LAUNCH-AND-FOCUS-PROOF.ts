import { createAppLaunchFocus, type LaunchWindow } from '../../../../apps/desktop/src/app-launch-focus.js';
import { coordinateSingleInstance, type SingleInstanceRuntime } from '../../../../apps/desktop/src/win-upgrade-guard.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

type Factory = typeof createAppLaunchFocus;

// Synthetic Electron events enter the same single-instance coordinator and activation handler as main.ts.
export function runLaunchFocus(ctx: SimWorldScenarioContext, factory: Factory = createAppLaunchFocus) {
  for (const platform of ['win32', 'darwin'] as const) {
    let visible = false, minimized = true, destroyed = false, focused = false, top = false;
    let created = 0, routed = 0, quit = 0;
    const actions: string[] = [];
    const observations: string[] = [];
    const win: LaunchWindow = {
      isDestroyed: () => destroyed,
      isMinimized: () => minimized,
      restore: () => { minimized = false; actions.push('restore'); },
      show: () => { visible = true; actions.push('show'); },
      setAlwaysOnTop: value => { top = value; actions.push(`top:${value}`); },
      moveTop: () => { actions.push('raise'); },
      focus: () => { focused = visible && !minimized && (platform !== 'win32' || top); actions.push('focus'); },
    };
    const activate = factory({ window: () => win, platform,
      createWindow: () => { created++; destroyed = false; },
      route: argv => { if (!argv.includes('--fixture-app')) return false; routed++; return true; },
      observe: outcome => observations.push(outcome),
    });
    let second!: (event: unknown, argv: readonly string[]) => void;
    const runtime: SingleInstanceRuntime = {
      requestSingleInstanceLock: () => true,
      on: (_event, handler) => { second = handler; },
      quit: () => { quit++; },
    };
    coordinateSingleInstance(runtime, [], { focusExistingWindow: activate });
    second({}, []);
    ctx.recorder.event('app-launch-focus.relaunch', { platform, visible, minimized, focused, top, actions, observations });
    if (!visible || minimized || !focused || top || created || observations[0] !== 'restored')
      return simWorldFailure('repeat-launch', 'The existing window was not restored, shown and focused');
    // Dock activation recovers a hidden shell even if unrelated windows remain open.
    visible = focused = false;
    activate();
    if (!visible || !focused || created || observations.at(-1) !== 'focused')
      return simWorldFailure('activate', 'The hidden shell remained inaccessible');
    destroyed = true;
    activate();
    if (created !== 1 || observations.at(-1) !== 'created')
      return simWorldFailure('closed-window', 'Activation did not recreate the closed shell');
    const before = actions.length;
    second({}, ['--fixture-app']);
    second({}, ['--quit-for-upgrade']);
    if (routed !== 1 || quit !== 1 || actions.length !== before || created !== 1)
      return simWorldFailure('routing', 'App routing or upgrade shutdown raised the shell');
    ctx.recorder.event('app-launch-focus.recovery', { platform, created, routed, quit, observations });
  }
  return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-APP-LAUNCH-AND-FOCUS-PROOF',
  title: 'Repeat launch and Dock activation recover the app window without stealing routed app focus',
  run: async ctx => runLaunchFocus(ctx),
}];

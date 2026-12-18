// WIN-DESKTOP-SETTINGS-CONNECTIONS-FIRST-CLICK (0.4.18 Win x64 recording 12-18) — Elanous menu › Settings › Connections & codes
// opened nothing on the first two presses and showed up on the third. Cause: the window was created from a menu click and only
// focus()ed — when a menu closes Windows gives the foreground back to the menu's owner (the main window), so press 1 left the new
// window behind it, and press 2's bare focus() was refused by the foreground lock (taskbar flash only). The scene drives the real
// GrantScreenOpener and the real raiseWindow (window-front.ts) on a stand-in Windows desktop that models exactly those two rules:
//   C1  first press → the window is in front after the menu closes        C2  a press while open (behind) → front · no second window
//   E1  a press while the main window is still loading → opens in front    E2  two quick presses → one window
//   E3  closed → press again → a new window in front                       old  without the raise: still behind after two presses
// The raise runs in the click and once more after the menu has closed (the close re-activates the main window afterwards).
import assert from 'node:assert/strict';
import { GrantScreenOpener, type GrantScreenWindowLike } from '../../../../apps/desktop/src/credit-redeem/grant-screen-window.js';
import { raiseWindow, type FrontWindow } from '../../../../apps/desktop/src/window-front.js';
import type { SimWorldScenario } from '../types.js';

interface StandIn { id: string; topmost: boolean; isDestroyed(): boolean; close(): void; paint(): void }

/** A stand-in Windows desktop: a z-order (front = last) · focus() on a window that is not in front is refused (foreground
 *  lock) unless it is topmost · topmost / moveTop lift it regardless · a closing menu hands the front back to its owner. */
function desktop() {
  const z: string[] = ['main'];
  const front = (): string | undefined => z.at(-1);
  const lift = (id: string): void => { const i = z.indexOf(id); if (i >= 0) z.splice(i, 1); z.push(id); };
  let created = 0;
  const windows: StandIn[] = [];
  const afterMenu: Array<() => void> = [];
  function createWindow(): GrantScreenWindowLike {
    created += 1;
    const id = `grant-${created}`;
    let destroyed = false;
    const closed: Array<() => void> = []; const ready: Array<() => void> = [];
    z.push(id); // a new window opens on top — until the menu closes
    const win = {
      id, topmost: false,
      webContents: { id: created, setWindowOpenHandler() {}, on() { return undefined; }, send() {} },
      loadFile: async () => undefined,
      isDestroyed: () => destroyed, isMinimized: () => false, restore() {},
      focus() { if (front() === id || win.topmost) lift(id); /* else: foreground lock → taskbar flash only */ },
      setAlwaysOnTop(flag: boolean) { win.topmost = flag; if (flag) lift(id); },
      moveTop() { lift(id); },
      on(event: string, listener: () => void) { if (event === 'closed') closed.push(listener); return undefined; },
      once(event: string, listener: () => void) { if (event === 'ready-to-show') ready.push(listener); return undefined; },
      close() { destroyed = true; z.splice(z.indexOf(id), 1); for (const l of closed) l(); },
      paint() { for (const l of ready.splice(0)) l(); },
    };
    windows.push(win);
    return win as unknown as GrantScreenWindowLike;
  }
  /** One press on the menu item: the click runs, the menu closes (Windows re-activates the main window), then first paint. */
  function press(opener: GrantScreenOpener): void {
    opener.open();
    lift('main');
    for (const fn of afterMenu.splice(0)) fn();
    for (const w of windows) if (!w.isDestroyed()) w.paint();
  }
  return { front, createWindow, press, windows, created: () => created, afterMenu: (fn: () => void) => { afterMenu.push(fn); } };
}

function opener(d: ReturnType<typeof desktop>, raise: boolean): GrantScreenOpener {
  return new GrantScreenOpener({
    createWindow: d.createWindow, htmlPath: '/app/grant-screen.html', preloadPath: '/app/grant-preload.cjs',
    ...(raise ? { raise: (win: GrantScreenWindowLike) => raiseWindow(win as unknown as FrontWindow, 'win32'), afterMenu: d.afterMenu } : {}),
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-DESKTOP-SETTINGS-CONNECTIONS-FIRST-CLICK',
  title: 'Windows: Settings › Connections & codes is in front on the first press',
  async run(ctx) {
    // old: the window as it was (focus only) — the 12-18 recording
    const old = desktop(); const o = opener(old, false);
    old.press(o); old.press(o);
    assert.notEqual(old.front(), 'grant-1', 'the stand-in reproduces the recording: still behind after two presses');
    assert.equal(old.created(), 1);
    ctx.recorder.event('connections.old', { front: old.front(), created: old.created() });

    const d = desktop(); const g = opener(d, true);
    d.press(g);
    assert.equal(d.front(), 'grant-1', 'C1: in front after the first press');
    d.press(g); d.press(g);
    assert.equal(d.created(), 1, 'C2/E2: presses while open never make a second window');
    assert.equal(d.front(), 'grant-1', 'C2: an open window comes back in front');
    d.windows[0]!.close();
    d.press(g);
    assert.equal(d.created(), 2, 'E3: closed → a new window');
    assert.equal(d.front(), 'grant-2', 'E3: in front');
    assert.ok(d.windows.every((w) => !w.topmost), 'never left always-on-top');

    // E1: pressed while the main window is still loading — the opener does not wait on it
    const l = desktop(); const h = opener(l, true);
    l.press(h);
    assert.equal(l.front(), 'grant-1', 'E1: opens in front');
    ctx.recorder.event('connections.fixed', { created: d.created(), front: d.front() });
    return { ok: true };
  },
}];

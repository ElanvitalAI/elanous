// ELANOUS-BROWSER-POPOUT — Independent popout browser window via Shift+Cmd+O and Dock return (#42943)
// Done-when 1: #42943 landed — ⇧⌘O (CmdOrCtrl+Shift+O) opens the built-in browser in an independent window and toggles/docks back without keymap conflicts.
// Done-when 2: Pop-out keeps the same page view, partition cookie, and agent driving state; Dock back / toolbar close / window close returns to the panel and remembers bounds.
// Done-when 3: Desktop scenario desktop/ELANOUS-BROWSER-POPOUT passes inside the isolated universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as desktopPopoutScenarios } from '../desktop/desktop-browser-popout.js';
import { jars, lastToolbarState, rig, toolbarOf, type Rect } from '../desktop/fake-desktop-browser.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELANOUS-BROWSER-POPOUT',
    title: 'Independent popout browser window via Shift+Cmd+O and Dock return (#42943)',
    async run(ctx) {
      const startedAt = performance.now();
      const failures: string[] = [];
      let checks = 0;
      const check = (name: string, actual: unknown, expected: unknown) => {
        checks += 1;
        ctx.recorder.event('elan-organ.popout.check', { name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      };

      jars.clear();

      // 1. Desktop scenario desktop/ELANOUS-BROWSER-POPOUT (#42943) & keymap contract checks.
      ctx.recorder.step('desktop-scenario');
      const desktopRoot = join(ctx.universeRoot, 'desktop-scenario');
      mkdirSync(desktopRoot, { recursive: true });
      const desktopChecks = new Map<string, { actual: unknown; expected: unknown }>();
      const desktopScene = desktopPopoutScenarios[0]!;
      const desktopOutcome = await desktopScene.run({
        ...ctx,
        scenarioId: desktopScene.id,
        universeRoot: desktopRoot,
        recorder: {
          ...ctx.recorder,
          event: (name: string, data?: Record<string, unknown>) => {
            ctx.recorder.event(name, data);
            if (name === 'desktop.check' && data && typeof data.name === 'string') {
              desktopChecks.set(data.name, { actual: data.actual, expected: data.expected });
            }
          },
        },
      });
      check('desktop/ELANOUS-BROWSER-POPOUT scenario passes', desktopOutcome, { ok: true });
      check('desktop keymap contract checks pass with zero conflicts and Shift+Cmd+O listed', {
        noConflicts: desktopChecks.get('browser keymap has no conflicts'),
        plainCtrlCaught: desktopChecks.get('a plain Ctrl app key or a taken key is caught'),
        popoutListed: desktopChecks.get('in-app shortcuts list names the pop-out key'),
      }, {
        noConflicts: { actual: [], expected: [] },
        plainCtrlCaught: { actual: 2, expected: 2 },
        popoutListed: { actual: true, expected: true },
      });

      // 2. ⇧⌘O popout opens independent window + Dock return (toolbar Dock, second ⇧⌘O toggle, window close).
      ctx.recorder.step('popout-and-dock-return');
      {
        const home = join(ctx.universeRoot, 'home-popout');
        const r = rig(home);
        r.pane.openForPerson('https://mail.example/');
        const page = r.views[1]!;
        page.webContents.session.cookies.set('mail.example:SID', 'signed-in');

        // ⇧⌘O menu action invokes togglePopout() -> opens one independent BaseWindow.
        r.pane.togglePopout();
        const win1 = r.windows[0]!;
        check('Shift+Cmd+O opens independent popout window with same page and session', {
          windows: r.windows.length,
          pageInPopout: page.parent === win1.contentView,
          toolbarInPopout: toolbarOf(r).parent === win1.contentView,
          mainHasPage: r.mainRoot.children.includes(page),
          isOpenInPanel: r.pane.isOpen(),
          poppedOut: r.pane.isPoppedOut(),
          title: win1.title,
          partition: page.webContents.session.partition,
          cookie: page.webContents.session.cookies.get('mail.example:SID'),
          toolbarPoppedOut: lastToolbarState(r, 'poppedOut'),
          pageBounds: page.bounds,
        }, {
          windows: 1,
          pageInPopout: true,
          toolbarInPopout: true,
          mainHasPage: false,
          isOpenInPanel: false,
          poppedOut: true,
          title: 'Inbox — Elanous Browser',
          partition: 'persist:elanous-browser',
          cookie: 'signed-in',
          toolbarPoppedOut: true,
          pageBounds: { x: 0, y: 74, width: 1100, height: 678 },
        });

        // Dock back via toolbar command.
        toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://dock');
        check('toolbar Dock returns view to panel without destroying page', {
          poppedOut: r.pane.isPoppedOut(),
          isOpen: r.pane.isOpen(),
          windowDestroyed: win1.isDestroyed(),
          pageInMain: page.parent === r.mainRoot,
          toolbarInMain: toolbarOf(r).parent === r.mainRoot,
          pageDestroyed: page.webContents.isDestroyed(),
          url: page.webContents.getURL(),
          cookie: page.webContents.session.cookies.get('mail.example:SID'),
        }, {
          poppedOut: false,
          isOpen: true,
          windowDestroyed: true,
          pageInMain: true,
          toolbarInMain: true,
          pageDestroyed: false,
          url: 'https://mail.example/',
          cookie: 'signed-in',
        });

        // Second ⇧⌘O toggle opens independent window, third ⇧⌘O toggle returns to Dock.
        r.pane.togglePopout();
        const win2 = r.windows[1]!;
        check('second togglePopout pops out again', { poppedOut: r.pane.isPoppedOut(), windows: r.windows.length }, { poppedOut: true, windows: 2 });
        r.pane.togglePopout();
        check('togglePopout while popped out returns to Dock', {
          poppedOut: r.pane.isPoppedOut(),
          isOpen: r.pane.isOpen(),
          windowDestroyed: win2.isDestroyed(),
          pageInMain: page.parent === r.mainRoot,
        }, {
          poppedOut: false,
          isOpen: true,
          windowDestroyed: true,
          pageInMain: true,
        });

        // Window close docks back and persists bounds.
        r.pane.togglePopout();
        const win3 = r.windows[2]!;
        win3.bounds = { x: 120, y: 90, width: 1000, height: 700 };
        win3.close();
        const saved = JSON.parse(readFileSync(join(home, '.elanous', 'desktop', 'browser-popout.json'), 'utf8')) as { bounds: Rect };
        check('window close docks back and persists bounds', {
          poppedOut: r.pane.isPoppedOut(),
          isOpen: r.pane.isOpen(),
          pageInMain: page.parent === r.mainRoot,
          savedBounds: saved.bounds,
        }, {
          poppedOut: false,
          isOpen: true,
          pageInMain: true,
          savedBounds: { x: 120, y: 90, width: 1000, height: 700 },
        });
      }

      // 3. Agent driving & off-screen recovery.
      ctx.recorder.step('agent-and-display-restore');
      {
        const home = join(ctx.universeRoot, 'home-agent');
        const r = rig(home);
        r.pane.show(false);
        await r.pane.agentAction('open', { url: 'https://shop.example/' });
        const agentPage = r.views[2]!;
        r.pane.togglePopout();
        const w = r.windows[0]!;
        const snap = await r.pane.agentAction('snapshot', {});
        check('agent keeps driving inside independent popout window', {
          agentPageInPopout: agentPage.parent === w.contentView,
          frame: w.contentView.background,
          bannerStarted: String(lastToolbarState(r, 'banner')).startsWith('Agent driving'),
          snapshot: snap.snapshot,
          poppedOut: r.pane.isPoppedOut(),
        }, {
          agentPageInPopout: true,
          frame: '#f2c744',
          bannerStarted: true,
          snapshot: 'heading "Inbox"',
          poppedOut: true,
        });

        const offscreenHome = join(ctx.universeRoot, 'home-offscreen');
        mkdirSync(join(offscreenHome, '.elanous', 'desktop'), { recursive: true });
        writeFileSync(
          join(offscreenHome, '.elanous', 'desktop', 'browser-popout.json'),
          JSON.stringify({ bounds: { x: 3200, y: 200, width: 900, height: 600 } }),
        );
        const rOff = rig(offscreenHome, { displays: [{ x: 0, y: 25, width: 1440, height: 875 }] });
        rOff.pane.togglePopout();
        check('off-screen saved bounds reopen centred on primary display', rOff.windows[0]!.getBounds(), { x: 270, y: 163, width: 900, height: 600 });
      }

      const timeMs = Math.max(1, Math.round(performance.now() - startedAt));
      ctx.recorder.event('simkit.metric', {
        tasks: checks,
        completed: checks - failures.length,
        hints: 0,
        calls: checks,
        costUsd: 0,
        timeMs,
      });

      if (failures.length > 0) return { ok: false, diff: failures.join('\n'), reason: failures[0]! };
      return { ok: true };
    },
  },
];

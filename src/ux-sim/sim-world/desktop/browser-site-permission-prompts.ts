import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { desktopBrowserPolicy } from '../../../../apps/desktop/src/browser-pane-policy.js';
import { BrowserPermissions } from '../../../../apps/desktop/src/browser-permissions.js';
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig, toolbarOf, type Rig } from './fake-desktop-browser.js';

const id = 'BROWSER-SITE-PERMISSION-PROMPTS';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'An embedded site asks the person and remembers the answer',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (!isDeepStrictEqual(actual, expected)) failures.push(name + ': got ' + JSON.stringify(actual));
    };
    const home = join(ctx.universeRoot, 'home');
    const origin = new URL(`https://seed-${ctx.seed}.example`).origin;
    const policy = desktopBrowserPolicy();
    const command = (r: Rig, action: string) => toolbarOf(r).webContents.emit('will-navigate',
      { preventDefault() {} }, `elanous-browser://${action}`);
    const prompt = (r: Rig) => lastToolbarState(r, 'permissionPrompt') as { id: string; origin: string; labels: string[] } | null;
    const r = rig(home);
    r.pane.openForPerson(origin);
    await Promise.resolve();
    function request(rig: Rig, permission: string, view = rig.views[1]!, details = {}) {
      const answers: boolean[] = [];
      rig.session.requestPermission!(view.webContents, permission, (answer) => answers.push(answer), {
        requestingUrl: view.webContents.getURL(), isMainFrame: true, ...details,
      });
      return answers;
    }
    const normalHeight = (toolbarOf(r).bounds?.height ?? 0);
    const camera = request(r, 'media', r.views[1]!, { mediaTypes: ['video'] });
    check('camera waits for the person', camera, []);
    const card = prompt(r);
    check('toolbar makes room below its controls', (toolbarOf(r).bounds?.height ?? 0) - normalHeight, policy.permissions.cardHeightPx);
    check('toolbar names the origin and camera', [card?.origin, card?.labels], [origin, ['Camera']]);
    command(r, `permission-allow?u=${card?.id}`);
    check('Allow grants the request', camera, [true]);
    const restarted = rig(home);
    restarted.pane.openForPerson(origin);
    check('new pane remembers camera', request(restarted, 'media', restarted.views[1]!, { mediaTypes: ['video'] }), [true]);
    check('Electron check honors only the granted media device',
      ['video', 'audio'].map((mediaType) => restarted.session.checkPermission!(
        restarted.views[1]!.webContents, 'media', origin, { isMainFrame: true, mediaType })), [true, false]);
    const otherProfile = new BrowserPermissions(home, 'second-profile', policy.permissions, () => true, () => {}, () => {});
    check('another profile does not inherit the grant', otherProfile.isAllowed(origin, ['camera']), false);
    check('a subframe cannot use the top-level grant', request(restarted, 'media', restarted.views[1]!, { mediaTypes: ['video'], isMainFrame: false }), [false]);
    check('an unrelated origin cannot use the grant', request(restarted, 'media', restarted.views[1]!, {
      mediaTypes: ['video'], requestingUrl: `https://other-${ctx.seed}.example`,
    }), [false]);
    check('screen capture remains denied', request(restarted, 'display-capture'), [false]);

    await restarted.pane.agentAction('open', { url: origin });
    const agent = restarted.views.at(-1)!;
    check('agent stays denied after the human allows the same origin', request(restarted, 'media', agent, { mediaTypes: ['video'] }), [false]);
    check('agent denial tells the person how to take over', restarted.logs.filter((line) => line.includes('open the site in a person tab to grant access')).length, 1);

    restarted.pane.openForPerson(origin);
    const location = request(restarted, 'geolocation');
    check('location waits for an answer', location, []);
    check('location is shown in the card', prompt(restarted)?.labels, ['Location']);
    const expired = prompt(restarted)?.id;
    await wait(policy.permissions.timeoutMs);
    check('unanswered location request is denied and card removed', [location, prompt(restarted)], [[false], null]);
    const retry = request(restarted, 'geolocation');
    command(restarted, `permission-allow?u=${expired}`);
    check('an expired Allow cannot answer another request', retry, []);
    command(restarted, `permission-block?u=${prompt(restarted)?.id}`);
    check('Block is remembered', [retry, request(restarted, 'geolocation')], [[false], [false]]);
    command(restarted, 'menu');
    const settings = restarted.menus.at(-1)?.find((row) => row.label === 'Site settings');
    settings?.submenu?.find((row) => row.label === 'Reset Location (Blocked)')?.click?.();
    const afterReset = request(restarted, 'geolocation');
    check('site settings reset prompts again', [afterReset, prompt(restarted)?.labels], [[], ['Location']]);
    await restarted.views[1]!.webContents.loadURL(`https://next-${ctx.seed}.example`);
    check('navigation denies a pending prompt', [afterReset, prompt(restarted)], [[false], null]);

    for (const [permission, label, details] of [
      ['media', 'Microphone', { mediaTypes: ['audio'] }],
      ['notifications', 'Notifications', {}],
      ['clipboard-read', 'Clipboard', {}],
    ] as const) {
      const answer = request(restarted, permission, restarted.views[1]!, details);
      check(`${label} is shown`, prompt(restarted)?.labels, [label]);
      command(restarted, `permission-allow?u=${prompt(restarted)?.id}`);
      check(`${label} is granted`, answer, [true]);
    }
    r.pane.hide();
    restarted.pane.hide();
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];

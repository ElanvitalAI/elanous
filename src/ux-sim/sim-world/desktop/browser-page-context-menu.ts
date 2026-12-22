import { join, basename } from 'node:path';
import { writeFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';
import { rig } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-PAGE-CONTEXT-MENU', title: 'Page context menu',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    let response = 0;
    const prompts: { message: string; buttons: string[] }[] = [];
    const r = rig(join(ctx.universeRoot, 'page-menu'), {
      showMessageBox: async (_window, { message, buttons }) => {
        prompts.push({ message, buttons });
        return { response };
      },
    });
    r.pane.openForPerson('https://example.test/');
    const page = r.views.find(v => v.webContents.loads.includes('https://example.test/'))!.webContents;
    const event = (linkURL: string, mediaType = 'image') => page.emit('context-menu', {}, { linkURL, mediaType, srcURL: 'https://example.test/image.png', selectionText: 'selected', isEditable: true, x: 1, y: 2 });
    event('https://example.test/link');
    let menu = r.menus.at(-1)!;
    check('page menu labels', menu.map(m => m.label), [
      'Open Link in New Tab', 'Copy Link Address', 'Copy Image', 'Save Image As…',
      'Copy', 'Paste', 'Ask Elanous about This', 'Inspect Element',
    ]);
    menu[1]!.click!(); check('copy link', r.clipboard.at(-1), 'https://example.test/link');
    menu[0]!.click!(); check('new tab', r.views.some(v => v.webContents.loads.includes('https://example.test/link')), true);
    for (const url of ['javascript:alert(1)', 'file:///secret']) { event(url); menu = r.menus.at(-1)!; check(`blocked ${url}`, menu[0]!.enabled, false); }
    const calls: string[] = [];
    const saved: string[] = [];
    Object.assign(page, {
      copyImageAt: (x: number, y: number) => calls.push(`image:${x},${y}`),
      downloadURL: (url: string) => {
        calls.push(`save:${url}`);
        saved.push(r.session.download(basename(new URL(url).pathname), p => writeFileSync(p, 'image'), page));
      },
      copy: () => calls.push('copy'),
      paste: () => calls.push('paste'),
      inspectElement: () => calls.push('inspect'),
    });
    event('https://example.test/link', 'video');
    menu = r.menus.at(-1)!;
    check('video cannot use image actions', menu.slice(2, 4).map(m => m.enabled), [false, false]);
    event('https://example.test/link'); menu = r.menus.at(-1)!;
    for (const index of [2, 3, 4, 5, 6, 7]) menu[index]!.click!();
    menu[3]!.click!();
    check('image, edit and inspect actions', calls, ['image:1,2', 'save:https://example.test/image.png', 'copy', 'paste', 'inspect', 'save:https://example.test/image.png']);
    check('save image collision', saved.map(path => basename(path)), ['image.png', 'image (1).png']);
    await page.loadURL('https://example.test/other');
    menu[4]!.click!();
    check('stale menu cannot edit another page', calls.filter(call => call === 'copy').length, 1);
    await r.pane.agentAction('open', { url: 'https://agent.example/' });
    const agent = r.views.find(v => v.webContents.loads.includes('https://agent.example/'))!.webContents;
    const before = r.menus.length;
    const agentLink = 'https://agent.example/link';
    const agentMode = async () => ((await r.pane.agentAction('state', {})).handoff as { mode?: string } | undefined)?.mode;
    agent.emit('context-menu', {}, { linkURL: agentLink });
    await Promise.resolve();
    check('takeover prompt', prompts, [{
      message: 'Take over this agent tab before using the page menu?',
      buttons: ['Cancel', 'Take over'],
    }]);
    check('cancel leaves the native menu closed', r.menus.length, before);
    check('cancel leaves the agent driving', await agentMode(), 'agent');
    response = 1;
    agent.emit('context-menu', {}, { linkURL: agentLink });
    await Promise.resolve();
    check('approval opens the native menu', r.menus.length, before + 1);
    check('approval hands the tab to the person', await agentMode(), 'handed-off');
    if (r.menus.length === before + 1) r.menus.at(-1)![1]!.click!();
    check('handed-off menu can copy the link', r.clipboard.at(-1), 'https://agent.example/link');
    return failures.length ? { ok: false, diff: failures.join('\n'), reason: failures[0] } : { ok: true };
  },
}];

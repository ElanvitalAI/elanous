import { join } from 'node:path';
import type { BrowserBookmark } from '../../../../apps/desktop/src/browser-bookmarks.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { lastToolbarState, rig, toolbarOf, type Rig } from './fake-desktop-browser.js';

const mod = process.platform === 'darwin' ? { meta: true } : { control: true };
const send = (r: Rig, command: string, params: Record<string, string> = {}) =>
  toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, `elanous-browser://${command}?${new URLSearchParams(params)}`);
const rows = (r: Rig) => lastToolbarState(r, 'bookmarks') as BrowserBookmark[] | undefined;

type BookmarkSceneContext = Pick<SimWorldScenarioContext, 'universeRoot'> & {
  recorder: Pick<SimWorldScenarioContext['recorder'], 'event'>;
};

export const simWorldScenarios = [{
  id: 'ELANOUS-BROWSER-CHROME-BOOKMARKS',
  title: 'Save, organize, and reopen a browser bookmark across restarts',
  async run(ctx: BookmarkSceneContext): Promise<SimWorldScenarioOutcome> {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (actual !== expected) failures.push(name);
    };
    const home = join(ctx.universeRoot, 'home-bookmarks');
    const url = 'https://docs.example/guide';
    const r = rig(home);
    r.pane.openForPerson(url);
    check('browser-only bookmark shortcut is consumed', r.views[1]!.webContents.press({ key: 'd', ...mod }), true);
    send(r, 'bookmark');
    send(r, 'bookmarks');
    check('repeated save selects one bookmark', rows(r)?.length, 1);
    const saved = rows(r)?.[0];
    check('duplicate highlights original', lastToolbarState(r, 'bookmarkSelected'), saved?.id);
    if (saved) {
      send(r, 'bookmarkedit', { id: saved.id, title: 'Field Guide', folder: 'Work' });
      const restarted = rig(home);
      restarted.pane.show(false);
      send(restarted, 'bookmarks');
      check('rename persists', rows(restarted)?.[0]?.title, 'Field Guide');
      check('folder persists', rows(restarted)?.[0]?.folder, 'Work');
      restarted.pane.popOut();
      send(restarted, 'bookmarksclose');
      check('close in pop-out hides the panel', lastToolbarState(restarted, 'bookmarksHeight'), 0);
      check('shortcut reopens bookmarks in pop-out', toolbarOf(restarted).webContents.press({ key: 'h', shift: true, ...mod }), true);
      check('pop-out reads the same collection', rows(restarted)?.[0]?.id, saved.id);
      send(restarted, 'bookmarkopen', { id: saved.id });
      check('bookmark opens in a new person tab', restarted.views.at(-1)?.webContents.loads.at(-1), url);
      send(restarted, 'bookmarkremove', { id: saved.id });
      check('removed bookmark disappears', rows(restarted)?.length, 0);
      send(r, 'bookmarks');
      check('other window reads the latest store', rows(r)?.length, 0);

      await r.pane.agentAction('open', { url: 'https://agent.example/' });
      send(r, 'space', { u: 'agent' });
      send(r, 'bookmark');
      check('agent page cannot be saved by the person toolbar', rows(r)?.length, 0);
    }
    return failures.length ? { ok: false, reason: failures[0], diff: failures.join('\n') } : { ok: true };
  },
}] satisfies readonly SimWorldScenario[];

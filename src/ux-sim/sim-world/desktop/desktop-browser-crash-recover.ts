// BROWSER-CRASH-RECOVER — sim scene over the REAL BrowserPane with fake Electron devices.
// Done-when: A person's tab that crashes shows a Reload card; the first crash reloads once automatically and pressing Reload is a separate human act.
// Done-when: An agent tab that crashes is handed to the person with a «page-crashed» receipt the agent can read.
// Done-when: A second crash of the same page shows no Reload card and performs zero retries (reload count does not increase).
import type { SimWorldScenario } from '../types.js';
import { lastToolbarState, rig, toolbarOf } from './fake-desktop-browser.js';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-CRASH-RECOVER',
  title: 'A crashed page shows a Reload card, hands an agent tab to the person with a receipt, and a second crash is never retried',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const toolbarPress = (r: ReturnType<typeof rig>, cmd: string) => toolbarOf(r).webContents.emit('will-navigate', { preventDefault() {} }, `elanous-browser://${cmd}`);
    const card = (r: ReturnType<typeof rig>) => lastToolbarState(r, 'crash') as { text: string; canReload: boolean } | null;

    // 1 · the person's tab crashes → Reload card → Reload → second crash → no card, no retry.
    {
      const r = rig(join(ctx.universeRoot, 'home-1'));
      r.pane.openForPerson('https://mail.example/');
      const page = r.views[1]!;
      let reloads = 0;
      page.webContents.reload = () => {
        reloads += 1;
        page.webContents.emit('did-navigate', {}, 'https://mail.example/');
      };
      page.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      check('first crash shows the Reload card', card(r), { text: 'mail.example crashed — reload to try again', canReload: true });
      check('first crash reloads once automatically', reloads, 1);
      // Execute the actual toolbar handler, not a synthetic direct reload command.
      const elements = new Map<string, any>();
      const $ = (id: string) => { if (!elements.has(id)) elements.set(id, { hidden: false, style: {}, classList: { toggle() {} } }); return elements.get(id); };
      let update: (state: unknown) => void = () => {};
      const script = readFileSync(join(import.meta.dir, '../../../../apps/desktop/src/browser-toolbar/handoff.js'), 'utf8');
      runInNewContext(script, { toolbar: { register: (fn: Function) => fn({ $, send: (cmd: string) => toolbarPress(r, cmd), update: (fn: typeof update) => { update = fn; } }) } });
      update({ crash: card(r) });
      check('actual Reload button is visible', $('crash-reload').hidden, false);
      $('crash-reload').onclick();
      check('Reload card button reloads once, and the card goes away', { reloads, card: card(r) }, { reloads: 2, card: null });
      page.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      page.webContents.emit('did-navigate', {}, 'https://mail.example/');
      const second = card(r);
      check('second crash has no Reload button', second?.canReload, false);
      check('second crash did zero retries', reloads, 2);
      page.webContents.emit('did-navigate', {}, 'https://news.example/');
      check('a different address clears the crash card', card(r), null);
    }

    // A hung renderer need not exit: unresponsive must also surface a human-controlled recovery.
    {
      const r = rig(join(ctx.universeRoot, 'home-hung'));
      r.pane.openForPerson('https://mail.example/');
      const page = r.views[1]!;
      let reloads = 0;
      page.webContents.reload = () => { reloads++; };
      page.webContents.emit('unresponsive');
      check('unresponsive page offers Reload', card(r)?.canReload, true);
      check('unresponsive page reloads once automatically', reloads, 1);
    }

    // 2 · the agent's tab crashes → handed to the person + a receipt the agent reads.
    {
      const r = rig(join(ctx.universeRoot, 'home-2'));
      r.pane.show(false);
      await r.pane.agentAction('open', { url: 'https://shop.example/' });
      const receipts: Array<{ action: string; out: { ok: boolean; code?: string; error?: string } }> = [];
      const world = (r.pane as unknown as { world: { recordAgentAction: (a: string, args: unknown, out: { ok: boolean; code?: string; error?: string }, ms: number) => void } }).world;
      const original = world.recordAgentAction.bind(world);
      world.recordAgentAction = (a, args, out, ms) => { receipts.push({ action: a, out }); original(a, args, out, ms); };
      const agentPage = r.views[2]!;
      const spaces = (r.pane as unknown as { spaces: import('../../../../apps/desktop/src/browser-spaces.js').BrowserSpaces }).spaces;
      const drive = spaces.drive('agent');
      agentPage.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      check('crash aborts the in-flight drive', drive.signal.aborted, true);
      check('crash advances the drive epoch', spaces.drive('agent').epoch > drive.epoch, true);
      let staleRejected = false;
      try { spaces.assertDriveReply('agent', drive); } catch { staleRejected = true; }
      check('crash rejects stale drive replies', staleRejected, true);
      const state = await r.pane.agentAction('state', {});
      check('agent tab is handed to the person', { mode: (r.pane as unknown as { spaces: { get(id: string): { mode: string } } }).spaces.get('agent').mode }, { mode: 'handed-off' });
      check('agent step receipt says page-crashed', receipts.map((x) => ({ action: x.action, ok: x.out.ok, code: x.out.code })), [{ action: 'page-crash', ok: false, code: 'page-crashed' }]);
      check('the agent can read that the page crashed', String(receipts[0]?.out.error).includes('handed to the person'), true);
      check('the person sees the Reload card on the agent tab', card(r)?.canReload, true);
      void state;
      let reloads = 0;
      (agentPage.webContents as unknown as { reload: () => void }).reload = () => { reloads += 1; };
      agentPage.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
      check('agent tab second crash: no Reload card, zero retries', { canReload: card(r)?.canReload, reloads }, { canReload: false, reloads: 0 });
      check('second crash receipt says not retried', String(receipts[1]?.out.error).includes('not retried'), true);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];

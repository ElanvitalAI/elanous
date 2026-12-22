import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { splitDeferredToolSpecs } from '../../../session-runtime/tier-flip.js';
import type { BridgeAction } from '../../../../apps/desktop/src/browser-bridge.js';
import { registerDesktopVerbs, type BrowserDoorDeps } from '../../../cli/browser-door.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { UserConfig } from '../../../user-config.js';
import { browserSpacesRig } from '../desktop/desktop-browser-spaces-handoff.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-HANDOFF-RESUME-CARD',
  title: 'Open one live desktop card and resume the original browser run after Done',
  async run(ctx) {
    const { pane, views } = browserSpacesRig(ctx.universeRoot);
    pane.show(false);
    const dir = join(ctx.universeRoot, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge.json'), JSON.stringify({ port: 45123, token: 'synthetic', pid: process.pid }));
    const run = { runId: 'run-' + ctx.seed, actorId: 'actor-' + ctx.seed };
    const dns = 'screen-' + ctx.seed + '.invalid';
    const cards: unknown[] = [];
    const actions: string[] = [];
    let pending: string | undefined;
    setDesktopBrowserDeps({ home: () => ctx.universeRoot, paneId: () => undefined, fetchImpl: async (url, init) => {
      const action = url.split('/').pop() as BridgeAction;
      const args = JSON.parse(String(init.body));
      actions.push(action);
      const result = await pane.bridgeStep(action, args);
      if (action === 'handoff') pending = String(result.handoffId);
      if (action === 'takeover') assert.equal(args.handoffId, pending);
      return Response.json({ ok: true, ...result });
    } });
    const deps: BrowserDoorDeps = {
      screenHost: async () => dns,
      screenAvailable: async url => new URL(url).hostname === dns,
      telegram: {
        config: { telegram: { enabled: true, botToken: 'synthetic', homeChannel: ctx.seed } } as UserConfig,
        fetchImpl: (async (_url: unknown, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          cards.push(body.reply_markup);
          assert.deepEqual(body.reply_markup, { inline_keyboard: [[{
            text: 'Open', url: 'https://' + dns + '/bot0/bot-wall.html?screens=Browser:bot0&control=1',
          }]] });
          assert(!JSON.stringify(body).includes('private-note'));
          views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
          return Response.json({ ok: true, result: { message_id: 1 } });
        }) as typeof fetch,
      },
    };
    const cli = async (verb: string, args: object, ...flags: string[]) => {
      const cmd = new Command();
      let line = '';
      registerDesktopVerbs(cmd, s => { line = s; }, () => {}, deps);
      await cmd.parseAsync([verb, '--json', '--args', JSON.stringify(args), ...(flags.includes('--host') ? [] : ['--local']), ...flags], { from: 'user' });
      return JSON.parse(line);
    };
    try {
      const chat = toolSurface('chat');
      const browse = splitDeferredToolSpecs(chat.specs, undefined, new Set(['browse'] as const));
      assert(browse.active.some(tool => tool.name === 'desktop_browser_open'));
      await chat.dispatch('desktop_browser_open', { ...run, url: 'https://' + dns },
        { cwd: ctx.universeRoot, signal: new AbortController().signal });
      const tab = views[2]!;
      const resumed = await cli('handoff', { ...run, note: 'private-note' });
      assert.equal(resumed.handoff?.mode, 'agent', JSON.stringify(resumed));
      assert.equal(cards.length, 1);
      assert.deepEqual(actions, ['open', 'handoff', 'state', 'takeover']);
      assert.equal((await cli('snapshot', run)).ok, true);
      const snapshot = DESKTOP_BROWSER_RUNTIMES.find(r => r.id === 'desktop_browser_snapshot')!;
      const observed = await snapshot.run(run, { surface: 'mcp' });
      assert('ok' in observed && observed.ok === true);
      assert.equal(views[2], tab);
      assert.equal(tab.loads.length, 1);
      const steps = pane['world'].bridge.ledger.list({ run: run.runId });
      assert.deepEqual(steps.map(s => s.action).sort(), ['handoff', 'open', 'snapshot', 'snapshot', 'takeover']);
      assert(steps.every(s => s.actorId === run.actorId && s.status === 'ok'));
      // A delayed takeover from the first card cannot consume the next Done.
      const original = pending;
      const next = await pane.bridgeStep('handoff', run);
      assert.notEqual(next.handoffId, pending);
      assert.equal((await cli('handoff', run)).alreadyPending, true);
      assert.equal(cards.length, 1);
      views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
      await assert.rejects(pane.bridgeStep('takeover', { ...run, handoffId: original }), /no longer ready/);
      assert.equal((await cli('state', {}, '--host', 'unknown-' + ctx.seed)).code, 'ineligible-host');
      const old = snapshot.spec.name;
      try {
        Object.assign(snapshot.spec, { name: 'wrong' });
        assert.throws(() => registerDesktopVerbs(new Command(), () => {}, () => {}, deps), /Invalid browser verb schema/);
      } finally { Object.assign(snapshot.spec, { name: old }); }
      ctx.recorder.event('browser.resumed', { cards: cards.length, steps: steps.length, run: run.runId });
      return { ok: true };
    } finally {
      setDesktopBrowserDeps(null);
      pane.hide();
    }
  },
}];

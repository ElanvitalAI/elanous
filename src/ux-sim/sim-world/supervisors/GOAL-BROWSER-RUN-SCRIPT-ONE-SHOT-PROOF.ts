import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { browserSpacesRig } from '../desktop/desktop-browser-spaces-handoff.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RUN-SCRIPT-ONE-SHOT-PROOF',
  title: 'One CLI script executes five verbs and persists five correlated receipts',
  async run(ctx) {
    const { pane } = browserSpacesRig(ctx.universeRoot);
    const calls: string[] = [];
    setDesktopBrowserDeps({ home: () => ctx.universeRoot, paneId: () => undefined,
      screenshotDir: () => join(ctx.universeRoot, 'shots'),
      fetchImpl: async (url, init) => {
        calls.push(url.split('/').at(-1)!);
        return fetch(url, init);
      },
    });
    const path = join(ctx.universeRoot, 'workflow.ts');
    const ledger = new StepLedger(join(ctx.universeRoot, '.elanous'), parseWorldPolicy());
    const run = async (source: string) => {
      writeFileSync(path, source);
      const lines: string[] = [];
      const exits: number[] = [];
      const cli = new Command().exitOverride();
      cli.configureOutput({ writeErr() {} });
      registerDesktopVerbs(cli, line => lines.push(line), code => exits.push(code), { notify: async () => false });
      await cli.parseAsync(['run', path, '--json'], { from: 'user' });
      assert.equal(lines.length, 1, 'One command must return one aggregate result');
      return { reply: JSON.parse(lines[0]!), exits };
    };
    try {
      await pane.startBridge();
      const url = new URL('https://script-' + ctx.seed + '.invalid/').href;
      const { reply, exits } = await run(`
        const url: string = ${JSON.stringify(url)};
        await browser.open({url});
        await browser.snapshot();
        await browser.screenshot();
        await browser.press_key({key: 'Tab'});
        await browser.evaluate({expression: '1 + 1'});
      `);
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(exits, []);
      const actions = ['open', 'snapshot', 'screenshot', 'press_key', 'evaluate'];
      const bridgeActions = ['open', 'snapshot', 'screenshot', 'presskey', 'evaluate'];
      assert.deepEqual(calls, bridgeActions);
      assert.deepEqual(reply.results.map((r: { verb: string }) => r.verb), actions);
      const receipts = ledger.list({ run: reply.runId }).reverse();
      assert.deepEqual(receipts.map(r => r.action), bridgeActions);
      assert(receipts.every(r => r.status === 'ok' && r.actorId === reply.actorId));
      ctx.recorder.event('browser-script.proof', { commands: 1, actions: calls, receipts: receipts.map(r => r.id) });
      calls.length = 0;
      const invalid = await run('await browser.open({}); await browser.snapshot();');
      assert.equal(invalid.reply.ok, false);
      assert.deepEqual(invalid.exits, [1]);
      assert.deepEqual(calls, []);
      assert.equal(invalid.reply.results[0].result.code, 'bad-request');
      const paused = await run('await browser.handoff(); await browser.snapshot();');
      // No notification transport in this fixture: failure must still stop the following verb.
      assert.equal(paused.reply.ok, false);
      assert.deepEqual(calls, ['handoff']);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { pane.stopBridge(); setDesktopBrowserDeps(null); }
  },
}];

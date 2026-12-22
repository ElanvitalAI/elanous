import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { debug } from '../../../debug/log.js';
import { handleMcpRequest } from '../../../mcp/server.js';
import { estimateTokens } from '../../../tokens.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import facts from '../../worlds/browser-fleet-facts.yaml';
import { browserSpacesRig } from '../desktop/desktop-browser-spaces-handoff.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'BROWSER-START-TOKEN-COUNT-RUN-ID';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Browser startup estimate matches tools/list and CLI steps share a validated run',
  async run({ universeRoot, recorder }) {
    const { pane } = browserSpacesRig(universeRoot);
    const estimates: unknown[] = [];
    const unsubscribe = debug.registerSink({ name: id, emit(row) {
      if (row.category === 'mcp.tools-list' && row.event === 'responded')
        estimates.push((row.data as Record<string, unknown>).browserStartupTokenEstimate);
    } });
    const cli = async (...argv: string[]) => {
      const command = new Command().exitOverride();
      const lines: string[] = [], exits: number[] = [];
      registerDesktopVerbs(command, line => lines.push(line), code => exits.push(code), {});
      await command.parseAsync([...argv, '--json'], { from: 'user' });
      assert.equal(lines.length, 1);
      const reply = JSON.parse(lines[0]!) as { ok: boolean; code?: string; runId?: string; results: { result: { ok: boolean } }[] };
      assert.deepEqual(exits, reply.ok ? [] : [1]);
      return reply;
    };
    setDesktopBrowserDeps({ home: () => universeRoot, paneId: () => undefined });
    try {
      for (const browserMode of [undefined, 'desktop'] as const) {
        const reply = await handleMcpRequest({ jsonrpc: '2.0', id, method: 'tools/list' }, { browserMode });
        assert.equal(reply.error, undefined);
        const descriptors = (reply.result as { tools: { name: string }[] }).tools.filter(t => t.name === 'browser');
        assert.equal(descriptors.length, 1);
        assert.equal(estimates.at(-1), estimateTokens(JSON.stringify(descriptors)), browserMode ?? 'default');
      }
      assert.equal(estimates.length, 2);
      await pane.startBridge();
      const run = randomUUID();
      const path = join(universeRoot, run + '.ts');
      const open = 'await browser.open({url:' + JSON.stringify(facts.document_origin) + '});';
      writeFileSync(path, open + 'await browser.snapshot();');
      const ledger = pane['world'].bridge.ledger;
      const before = ledger.list().length;
      for (const args of [['open', '--local'], ['run', path]]) {
        const bad = await cli(...args, '--run-id', '../bad');
        assert.equal(bad.ok, false);
        assert.equal(bad.code, 'invalid-run-id');
      }
      assert.equal(ledger.list().length, before);
      const script = await cli('run', path, '--run-id', run);
      assert.equal(script.ok, true);
      assert.equal(script.runId, run);
      const single = await cli('snapshot', '--local', '--run-id', run);
      assert.equal(single.ok, true);
      const steps = ledger.list({ run }).reverse();
      assert.deepEqual(steps.map(step => step.action), ['open', 'snapshot', 'snapshot']);
      assert.ok(steps.every(step => step.run === run && step.status === 'ok'));
      assert.equal(steps[0]!.actorId, steps[1]!.actorId);
      assert.notEqual(steps[1]!.actorId, steps[2]!.actorId);
      writeFileSync(path, open + 'await browser.open({}); await browser.snapshot();');
      const failed = await cli('run', path, '--run-id', randomUUID());
      assert.equal(failed.ok, false);
      assert.deepEqual(failed.results.map(r => r.result.ok), [true, false]);
      recorder.event('browser.startup', { estimates, run, receipts: steps.length });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { unsubscribe(); pane.stopBridge(); setDesktopBrowserDeps(null); }
  },
}];

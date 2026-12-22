import { strict as assert } from 'node:assert';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { runFleetBrowserVerb } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DESKTOP-BROWSER-AGENT-DOOR-PROOF',
  title: 'Desktop runtime verbs, fleet SSH and human return through the browser CLI',
  async run({ universeRoot }) {
    const home = mkdtempSync(join(universeRoot, 'browser-'));
    const { pane, views } = rig({ home });
    const calls: string[] = [], cards: string[] = [];
    const marker = 'synthetic-private-marker';
    let delivered = true;
    let command = '', stdin = '';
    const spawnImpl = ((_bin: string, argv: string[]) => {
      command = argv.join(' ');
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
      child.stdin.on('data', chunk => { stdin += chunk; });
      child.stdin.on('end', () => {
        child.stdout.write('{"ok":true,"snapshot":"remote"}');
        child.emit('close', 0);
      });
      return child;
    }) as unknown as typeof spawn;
    const cli = async (verb: string, args = {}, ...options: string[]) => {
      let reply: Record<string, unknown> = {}, status = 0;
      const program = new Command();
      registerBrowserAnnotateCommand(program, {
        out: { log: line => { reply = JSON.parse(line); } }, exit: code => { status = code; },
        notify: async text => {
          cards.push(text);
          if (!delivered) return false;
          assert.equal((await cli('takeover')).ok, false);
          views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
          return true;
        },
        remote: (host, name, data, ms) => runFleetBrowserVerb(host, name, data, ms,
          { hosts: ['fixture'], ssh: { spawnImpl, platform: 'linux' } }),
      });
      const browser = program.commands.find(c => c.name() === 'browser')!;
      for (const rt of DESKTOP_BROWSER_RUNTIMES) {
        const cmd = browser.commands.find(c => c.name() === rt.id.replace(/^desktop_browser_/, ''));
        assert.equal(cmd?.description(), rt.spec.description);
      }
      await program.parseAsync(['browser', verb, '--args', JSON.stringify(args), '--json', ...(options.includes('--host') ? [] : ['--local']), ...options], { from: 'user' });
      assert.equal(status, reply.ok ? 0 : 1);
      return reply;
    };
    setDesktopBrowserDeps({ home: () => home, fetchImpl: (url, init) => {
      calls.push(String(url).split('/').at(-1)!);
      return fetch(url, init);
    } });
    FakeWc.hook = method => method === 'Accessibility.getFullAXTree'
      ? { nodes: [{ nodeId: crypto.randomUUID(), role: { value: 'button' }, name: { value: 'Continue' } }] } : undefined;
    try {
      await pane.startBridge();
      assert.equal((await cli('open', { url: 'https://login.example/' })).ok, true);
      assert.match(String((await cli('snapshot')).snapshot), /Continue/);
      assert.equal((await cli('handoff', { note: marker })).ok, true);
      assert.deepEqual(calls, ['open', 'snapshot', 'handoff', 'takeover', 'state', 'takeover']);
      assert.equal(((await cli('state')).handoff as { mode: string }).mode, 'agent');
      assert.ok(pane.isAgentDriving());
      assert.equal(cards.length, 1);
      assert.ok(cards[0]!.includes('press Done') && !cards[0]!.includes(marker));
      delivered = false;
      assert.equal((await cli('handoff')).code, 'notification-failed');
      assert.equal((await cli('snapshot')).ok, false);
      assert.equal((await cli('open', {}, '--host', 'fixture')).code, 'bad-request');
      assert.equal((await cli('snapshot', {}, '--host', 'unknown')).ok, false);
      assert.equal(command, '');
      assert.equal((await cli('snapshot', { instance: marker }, '--host', 'fixture')).snapshot, 'remote');
      assert.ok(command.endsWith('fixture elanous browser snapshot --args - --json --no-wait --local'));
      assert.ok(!command.includes(marker));
      assert.deepEqual(JSON.parse(stdin), { instance: marker });
      return { ok: true };
    } finally {
      pane.stopBridge();
      FakeWc.hook = null;
      setDesktopBrowserDeps(null);
      rmSync(home, { recursive: true, force: true });
    }
  },
}];

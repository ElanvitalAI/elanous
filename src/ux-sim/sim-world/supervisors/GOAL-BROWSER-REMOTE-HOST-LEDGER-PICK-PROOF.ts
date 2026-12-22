import { strict as assert } from 'node:assert';
import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { hostname } from 'node:os';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { resolveFacts, type ActorLike } from '../../../kit/resource-facts/facts.js';
import { fleetHosts, parseBrowserFleetPolicy } from '../../../nexus/worker-registry/browser-fleet.js';
import { runFleetBrowserVerb } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-REMOTE-HOST-LEDGER-PICK-PROOF',
  title: 'Browser CLI follows world browser tags and health without a host argument',
  async run(ctx) {
    const actor = (host: string, tags: string[], health = 'ready'): ActorLike => ({
      id: `host:${host}`, kind: 'host', host, declaredState: 'active', state: 'active', reason: null,
      meta: { tags, registryHealth: health, roles: [], health: 'healthy' },
    });
    const a = actor('synthetic-browser-a', ['role:browser']);
    const b = actor('synthetic-browser-b', []);
    const hq = actor('synthetic-control', ['role:browser']);
    const local = actor(hostname(), ['role:browser']);
    const paid = actor('synthetic-paid', ['role:browser']);
    paid.meta.paid = true;
    const actors = [hq, local, paid, a, b];
    let reads = 0;
    const facts = () => { reads++; return resolveFacts({ actors, ledger: null, policy: null, hqHost: hq.host }); };
    const eligible = () => fleetHosts(parseBrowserFleetPolicy().hostSelector, facts());
    const calls: { host: string; command: string; args: Record<string, unknown> }[] = [];
    let handoff = false;
    const spawnImpl = ((_bin: string, argv: string[]) => {
      const command = argv.at(-1)!;
      const host = argv.at(-2)!;
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
      let input = '';
      child.stdin.on('data', chunk => { input += chunk; });
      child.stdin.on('end', () => {
        calls.push({ host, command, args: JSON.parse(input) });
        assert(command.endsWith('--no-wait --local'), 'forwarded command must terminate routing');
        const reply = handoff ? { ok: true, instance: 'synthetic-pane', handoffId: 'synthetic-handoff',
          handoff: { mode: command.includes(' handoff ') ? 'handed-off' : command.includes(' state ') ? 'returned' : 'agent', space: 'agent' } }
          : { ok: true, host };
        child.stdout.write(JSON.stringify(reply));
        child.emit('close', 0);
      });
      return child;
    }) as unknown as typeof spawn;
    const cli = async (verb = 'state', flags: string[] = [], args = {}) => {
      let reply: Record<string, unknown> = {}, status = 0;
      const program = new Command();
      registerBrowserAnnotateCommand(program, {
        facts, out: { log: line => { reply = JSON.parse(line); } }, exit: code => { status = code; },
        remote: (host, name, data, ms) => runFleetBrowserVerb(host, name, data, ms,
          { hosts: eligible(), ssh: { spawnImpl, platform: 'linux' } }),
        screenHost: async host => { assert.equal(host, b.host); return undefined; },
        notify: async () => {
          // Newly eligible host must not move an already-running human handoff.
          a.meta.tags = ['role:browser']; a.meta.registryHealth = 'ready';
          return true;
        },
      });
      await program.parseAsync(['browser', verb, '--json', '--args', JSON.stringify(args), ...flags], { from: 'user' });
      assert.equal(status, reply.ok ? 0 : 1);
      return reply;
    };
    const desktop = join(ctx.universeRoot, '.elanous', 'desktop');
    mkdirSync(desktop, { recursive: true });
    writeFileSync(join(desktop, 'browser-bridge.json'), JSON.stringify({ port: 45123, token: 'synthetic', pid: process.pid }));
    setDesktopBrowserDeps({ home: () => ctx.universeRoot, paneId: () => undefined,
      fetchImpl: async () => Response.json({ ok: true, local: true }) });
    try {
      const beforeLocal = reads;
      assert.equal((await cli('state', ['--local'])).local, true);
      assert.equal(reads, beforeLocal);
      assert.equal(calls.length, 0);
    } finally { setDesktopBrowserDeps(null); }
    assert.deepEqual(eligible(), [a.host]);
    assert.equal((await cli()).host, a.host);
    a.meta.tags = []; b.meta.tags = ['role:browser'];
    assert.equal((await cli()).host, b.host);
    a.meta.tags = ['role:browser']; a.meta.registryHealth = 'down';
    assert.equal((await cli()).host, b.host);
    a.meta.registryHealth = 'ready';
    assert.equal((await cli('state', ['--host', b.host!])).host, b.host);
    a.meta.registryHealth = 'down';
    const before = calls.length;
    assert.equal((await cli('state', ['--host', a.host!])).code, 'ineligible-host');
    assert.equal((await cli('state', ['--host', b.host!, '--local'])).code, 'bad-request');
    assert.equal((await cli('state', [], { unknownArgument: true })).code, 'bad-request');
    assert.equal(calls.length, before);
    handoff = true;
    assert.equal((await cli('handoff', [], { note: 'synthetic request' })).ok, true);
    assert.deepEqual(calls.slice(before).map(c => c.host), [b.host, b.host, b.host]);
    assert.deepEqual(calls.slice(before).map(c => c.command.split(' ')[2]), ['handoff', 'state', 'takeover']);
    b.meta.registryHealth = 'down'; a.meta.registryHealth = 'down';
    assert.deepEqual(eligible(), []);
    ctx.recorder.event('browser.ledger-selection', { hosts: calls.map(c => c.host), noEligibleHosts: true });
    // proc-lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a;
    // no process lifecycle is introduced; the existing SSH adapter receives synthetic events.
    return { ok: true };
  },
}];

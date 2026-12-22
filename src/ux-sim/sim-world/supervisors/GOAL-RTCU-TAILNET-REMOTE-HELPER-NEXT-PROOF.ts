import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { Command } from 'commander';
import { registerDesktopVerbs, type BrowserDoorDeps } from '../../../cli/browser-door.js';
import { runFleetBrowserVerb } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-TAILNET-REMOTE-HELPER-NEXT-PROOF',
  title: 'Discover two tailnet devices and execute one authorized remote browser verb',
  async run(ctx) {
    // Synthetic world facts; no production host, account or remote process is contacted.
    const hosts = [`sim-mac-${ctx.seed}`, `sim-win-${ctx.seed}`];
    let eligible = [...hosts];
    let status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'self.sim.invalid.' },
      Peer: Object.fromEntries(hosts.map(host => [host, { DNSName: `${host}.sim.invalid.`, Online: true }])) });
    const executions: { host: string; command: string; input: unknown }[] = [];
    const spawnImpl = ((_exe: string, argv: string[]) => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
      let input = '';
      child.stdin.on('data', data => { input += data.toString(); });
      child.stdin.on('finish', () => {
        executions.push({ host: argv.at(-2)!, command: argv.at(-1)!, input: JSON.parse(input) });
        child.stdout.write(JSON.stringify({ ok: true, output: 'Remote browser state', tabs: [] }));
        child.emit('close', 0);
      });
      return child;
    }) as unknown as typeof spawn;
    const deps: BrowserDoorDeps = {
      tailnetDiscovery: { status: async () => { if (status === 'unavailable') throw Error('Tailnet discovery unavailable.'); return status; }, hosts: async () => eligible },
      remote: (host, verb, args, timeout) => runFleetBrowserVerb(host, verb, args, timeout,
        { hosts: eligible, ssh: { spawnImpl, platform: 'linux' } }),
    };
    const cli = async (...args: string[]) => {
      const output: string[] = [];
      let code = 0;
      const program = new Command();
      registerDesktopVerbs(program.command('browser'), row => output.push(row), n => { code = n; }, deps);
      await program.parseAsync(['browser', ...args], { from: 'user' });
      return { code, text: output.join('\n') };
    };
    const listed = await cli('devices', '--json');
    assert.equal(listed.code, 0);
    const devices = JSON.parse(listed.text).devices;
    assert.deepEqual(devices, hosts.map(host => ({ name: `${host}.sim.invalid`, host })));
    const rows = await cli('devices');
    assert.deepEqual(rows.text.split('\n'), hosts.map(host => `${host}.sim.invalid | --host ${host}`));
    const run = await cli('state', '--host', devices[0].host, '--json', '--no-wait');
    assert.equal(run.code, 0);
    assert.equal(JSON.parse(run.text).ok, true);
    assert.deepEqual(executions, [{ host: hosts[0], command: 'elanous browser state --args - --json --no-wait --local', input: {} }]);
    ctx.recorder.event('tailnet-discovery-and-execution', { devices, executions });

    // Discovery never grants access. Revocation after listing must block the same selection.
    eligible = [];
    assert.equal((await cli('state', '--host', devices[0].host, '--json')).code, 1);
    assert.equal(executions.length, 1);
    assert.ok(JSON.parse((await cli('devices', '--json')).text).devices.every((d: { host: unknown }) => d.host === null));
    eligible = [hosts[0]!];
    status = JSON.stringify({ BackendState: 'Running', Peer: {
      first: { DNSName: `${hosts[0]}.one.invalid.` }, second: { DNSName: `${hosts[0]}.two.invalid.` },
    } });
    assert.ok(JSON.parse((await cli('devices', '--json')).text).devices.every((d: { host: unknown }) => d.host === null));
    status = 'unavailable';
    assert.equal((await cli('devices', '--json')).code, 1);
    status = '{broken';
    assert.equal((await cli('devices', '--json')).code, 1);
    status = JSON.stringify({ BackendState: 'Stopped' });
    assert.equal((await cli('devices', '--json')).code, 1);
    status = JSON.stringify({ BackendState: 'Running', Peer: {} });
    assert.deepEqual(JSON.parse((await cli('devices', '--json')).text), { ok: true, devices: [] });
    // proc-lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a.
    // No process lifecycle is added; the existing SSH adapter owns the remote command.
    return { ok: true };
  },
}];

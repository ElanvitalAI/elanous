// Main already implements the cell: exercise its ledger -> facts -> CLI -> fleet -> SSH path.
import { Command } from 'commander';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { writeHost, type HostWrite } from '../../../resource-ledger/host-registry.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { runFleetBrowserVerb } from '../../../nexus/worker-registry/browser-fleet-remote.js';
import type { SshFsDeps } from '../../../ssh/ssh-fs.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-REMOTE-HOST-LEDGER-PICK',
  title: 'Browser host selection follows ledger tags',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-ledger.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const ledgerPath = join(ctx.universeRoot, 'browser-world.jsonl');
    const policyFile = join(ctx.universeRoot, 'browser-policy.json');
    writeFileSync(policyFile, '{}');
    const mutate = (change: Omit<HostWrite, 'by' | 'reason'>) => {
      const plan = writeHost({ ...change, by: 'GUARDIAN', reason: 'Synthetic browser selection evidence' }, { ledgerPath });
      check('ledger mutation', plan.result, 'applied');
    };
    const facts = () => resourceFacts({ ledgerPath, policyFile, fresh: true });
    const calls: unknown[] = [];
    const ssh: SshFsDeps = {
      spawnImpl: ((_cmd: string, argv: string[]) => {
        const child = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() { return true; },
        });
        let input = '';
        child.stdin.on('data', chunk => { input += chunk.toString(); });
        child.stdin.on('finish', () => {
          calls.push([argv.at(-2), argv.at(-1), JSON.parse(input)]);
          child.stdout.end('{"ok":true,"snapshot":"Synthetic browser"}');
          child.emit('close', 0);
        });
        return child;
      }) as unknown as SshFsDeps['spawnImpl'],
    };
    const run = async (host?: string) => {
      const lines: string[] = [];
      const exits: number[] = [];
      const program = new Command().exitOverride();
      registerDesktopVerbs(program.command('browser'), line => lines.push(line), code => exits.push(code), {
        facts,
        remote: (host, verb, args, timeout, deps) => runFleetBrowserVerb(host, verb, args, timeout, { ...deps, ssh }),
      });
      await program.parseAsync(['node', 'eln', 'browser', 'snapshot', '--json', '--no-wait', ...(host ? ['--host', host] : [])]);
      return { reply: JSON.parse(lines.at(-1)!), exits };
    };
    mutate({ op: 'add', host: 'sim-browser-alpha', kind: 'host', addTags: ['role:browser'], health: 'ready' });
    mutate({ op: 'add', host: 'sim-browser-beta', kind: 'host', addTags: ['role:browser'], health: 'down' });
    check('first omitted host succeeds', (await run()).reply.ok, true);
    // Only health changes: same host identities, ordering, capability tags, policy and invocation.
    mutate({ op: 'set', host: 'sim-browser-alpha', health: 'down' });
    mutate({ op: 'set', host: 'sim-browser-beta', health: 'ready' });
    check('health-only switch succeeds', (await run()).reply.ok, true);
    // Both healthy; only capability tags now choose beta, then alpha.
    mutate({ op: 'tag', host: 'sim-browser-alpha', removeTags: ['role:browser'] });
    mutate({ op: 'set', host: 'sim-browser-alpha', health: 'ready' });
    check('non-browser ready host excluded', (await run()).reply.ok, true);
    mutate({ op: 'tag', host: 'sim-browser-alpha', addTags: ['role:browser'] });
    mutate({ op: 'tag', host: 'sim-browser-beta', removeTags: ['role:browser'] });
    check('browser-tag-only switch succeeds', (await run()).reply.ok, true);
    check('actual SSH destinations and command', calls, [
      ['sim-browser-alpha', 'elanous browser snapshot --args - --json --no-wait --local', {}],
      ['sim-browser-beta', 'elanous browser snapshot --args - --json --no-wait --local', {}],
      ['sim-browser-beta', 'elanous browser snapshot --args - --json --no-wait --local', {}],
      ['sim-browser-alpha', 'elanous browser snapshot --args - --json --no-wait --local', {}],
    ]);
    check('unknown explicit host refused', await run('sim-browser-absent'), {
      reply: { ok: false, code: 'ineligible-host', output: 'This host is not eligible for browser work.' }, exits: [1],
    });
    check('refusal never contacts a device', calls.length, 4);
    check('policy unchanged', readFileSync(policyFile, 'utf8'), '{}');
    const root = resolve(import.meta.dir, '../../../..');
    const files = ['src/cli/browser-door.ts', 'src/nexus/worker-registry/browser-fleet.ts',
      'src/nexus/worker-registry/browser-fleet-remote.ts', 'src/ssh/remote-browser.ts', 'graphs/policies/browser-workers.yaml'];
    // Search every registered default host name, synthetic destination, and IPv4 literal in the routing implementation.
    const names = [...DEFAULT_HOSTS.map(row => row.host), 'sim-browser-alpha', 'sim-browser-beta'];
    const escaped = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const pattern = `\\b(${escaped.join('|')})\\b|\\b([0-9]{1,3}\\.){3}[0-9]{1,3}\\b`;
    const search = spawnSync('rg', ['-n', pattern, ...files], { cwd: root, encoding: 'utf8', env: process.env });
    ctx.recorder.event('browser-ledger.literal-search', { files, pattern, status: search.status, output: search.stdout, error: search.stderr });
    check('host literal search exit (zero matches)', search.status, 1);
    check('host literal matches', search.stdout, '');
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];

// Exercise the real Commander door and desktop runtimes against synthetic devices.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDesktopVerbs } from '../../../cli/browser-door.js';
import { setDesktopBrowserDeps } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-BROWSER-AGENT-DOOR',
  title: 'Desktop browser CLI uses existing tools across handoff and remote hosts',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('browser-door.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    };
    const dir = join(ctx.universeRoot, '.elanous', 'desktop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'browser-bridge.json'), JSON.stringify({ port: 45123, token: 'synthetic', pid: process.pid }));
    const requests: unknown[] = [];
    const words: unknown[] = [];
    setDesktopBrowserDeps({ home: () => ctx.universeRoot, paneId: () => undefined, fetchImpl: async (url, init) => {
      const action = url.split('/').pop();
      const { __personText, ...payload } = JSON.parse(String(init.body));
      words.push(__personText?.from ?? null);
      requests.push([action, payload, (init.headers as Record<string, string>).authorization]);
      if (action === 'snapshot') return Response.json({ ok: true, snapshot: 'button Buy' });
      return Response.json({ ok: true, url: 'https://shop.example/', title: 'Shop', filled: true });
    } });
    const remoteCalls: unknown[] = [];
    const remote = async (host: string, verb: string, data: Record<string, unknown>, _timeout: number) => {
      remoteCalls.push([host, verb, data]);
      if (verb === 'handoff') return { ok: true, instance: 'remote-instance', handoff: { mode: 'handed-off' } };
      if (verb === 'state') return { ok: true, handoff: { mode: 'returned' } };
      return { ok: true, handoff: { mode: 'agent' } };
    };
    const lines: string[] = [];
    const exits: number[] = [];
    let notifications = 0;
    const run = async (...args: string[]) => {
      const program = new Command();
      const browser = program.command('browser');
      registerDesktopVerbs(browser, line => lines.push(line), code => exits.push(code), { remote, notify: async () => { notifications++; return true; } });
      await program.parseAsync(['node', 'eln', 'browser', ...args, '--json', ...(args.includes('--host') ? [] : ['--local'])]);
      return JSON.parse(lines.pop()!);
    };
    try {
      check('open', (await run('open', '--args', '{"url":"https://shop.example/"}')).ok, true);
      check('snapshot', (await run('snapshot')).ok, true);
      check('click', (await run('click', '--args', '{"selector":"#buy"}')).ok, true);
      check('fill', (await run('fill_credential', '--args', '{"submit":true}')).ok, true);
      check('existing bridge actions and payloads', requests, [
        ['open', { url: 'https://shop.example/' }, 'Bearer synthetic'],
        ['snapshot', {}, 'Bearer synthetic'],
        ['click', { selector: '#buy' }, 'Bearer synthetic'],
        ['fill', { submit: true }, 'Bearer synthetic'],
      ]);
      check('only typed arguments go along as the words of the command', words, ['command', null, 'command', 'command']);
      check('handoff resumes', (await run('handoff', '--host', 'desk-a')).handoff.mode, 'agent');
      check('remote host and instance survive handoff', remoteCalls, [
        ['desk-a', 'handoff', {}], ['desk-a', 'state', { instance: 'remote-instance' }], ['desk-a', 'takeover', { instance: 'remote-instance' }],
      ]);
      check('human notified once', notifications, 1);
      remoteCalls.length = 0;
      check('no-wait leaves the handoff pending', (await run('handoff', '--host', 'desk-a', '--no-wait')).handoff.mode, 'handed-off');
      check('without waiting there is no automatic resumption', remoteCalls, [['desk-a', 'handoff', {}]]);
      check('no extra notification', notifications, 1);
      check('no command failed', exits, []);
    } finally { setDesktopBrowserDeps(null); }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];

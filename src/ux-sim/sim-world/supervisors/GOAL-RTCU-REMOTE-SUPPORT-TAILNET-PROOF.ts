import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-REMOTE-SUPPORT-TAILNET-PROOF',
  title: 'Tailnet remote support reaches one viewer and preserves the authentication boundary',
  async run(ctx) {
    const facts = { alias: 'support-fixture', dns: 'support-fixture.test.invalid', ip: '100.64.0.7' };
    const checks: boolean[] = [];
    const check = (name: string, pass: boolean) => {
      checks.push(pass);
      ctx.recorder.event('remote-support-check', { name, pass });
    };
    let status = 200;
    const received: string[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
      received.push(`${request.method} ${new URL(request.url).pathname}`);
      return new Response(null, { status });
    } });
    let peers = true;
    let fail = false;
    const requests: { url: string; redirect?: RequestRedirect; timed: boolean }[] = [];
    const audit: string[] = [];
    const call = async (...args: string[]) => {
      const program = new Command();
      const output: string[] = [];
      const exits: number[] = [];
      registerBrowserAnnotateCommand(program, {
        out: { log: text => output.push(text) }, exit: code => exits.push(code),
        support: {
          probe: { sshHostname: async () => facts.ip,
            peers: async () => peers ? [{ dnsName: facts.dns, ips: [facts.ip] }] : [] },
          fetch: Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
            const url = String(input);
            requests.push({ url, redirect: init?.redirect, timed: init?.signal instanceof AbortSignal });
            if (fail) throw new Error('synthetic transport failure');
            // Only transport is synthetic: production resolution, URL, probe and CLI judgment run unchanged.
            const target = new URL(url);
            return fetch(new URL(target.pathname + target.search, server.url), init);
          }, { preconnect: fetch.preconnect }) as typeof fetch,
          record: code => audit.push(code),
          consent: () => true,
        },
      });
      await program.parseAsync(['browser', 'remote-support', '--host', facts.alias, ...args], { from: 'user' });
      return { body: JSON.parse(output[0]!), exits };
    };
    try {
      const first = await call();
      const expected = `https://${facts.dns}/bot0/bot-wall.html?screens=Support:bot0`;
      check('one viewer connection through the real CLI', first.body.ok === true && first.body.url === expected
        && first.exits.length === 0 && received.length === 1 && received[0] === 'HEAD /bot0/bot-wall.html');
      check('view-only by default; no authenticated-session claim', first.body.mode === 'view-only'
        && first.body.code === 'viewer-reachable' && !first.body.url.includes('control=1'));
      check('bounded HTTPS probe never follows redirects', requests[0]?.url === expected
        && requests[0]?.redirect === 'error' && requests[0]?.timed === true);
      const controlled = await call('--control');
      check('control requires an explicit request', controlled.body.mode === 'control-requested'
        && controlled.body.url === expected + '&control=1');
      peers = false;
      const before = requests.length;
      const absent = await call();
      check('unknown peer cannot trigger a connection', absent.body.ok === false && absent.exits[0] === 1
        && requests.length === before && absent.body.url === undefined);
      peers = true;
      status = 503;
      const unavailable = await call();
      check('failed viewer probe provides no link', unavailable.body.code === 'viewer-unavailable'
        && unavailable.exits[0] === 1 && unavailable.body.url === undefined);
      status = 302;
      check('redirect is not a successful connection', (await call()).body.ok === false);
      fail = true;
      check('transport failure provides a recovery result', (await call()).body.code === 'connection-failed');
      const invalidBefore = requests.length;
      check('invalid alias never reaches transport', (await call('--host', '-oProxyCommand=bad')).body.ok === false
        && requests.length === invalidBefore);
      check('connection outcomes are observable', audit.includes('viewer-reachable') && audit.includes('tailnet-unavailable')
        && audit.includes('viewer-unavailable') && audit.includes('connection-failed'));
      return checks.every(Boolean) ? { ok: true } : { ok: false, reason: 'Remote support connection contract failed', diff: JSON.stringify(checks) };
    } finally { await server.stop(true); }
  },
}];

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { authorizeTailnetRequest } from '../../../remote-helper/tailnet-helper.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-REMOTE-SUPPORT-TAILNET',
    title: 'Tailnet remote support connects authorized client and denies missing consent',
    async run(ctx) {
      const facts = {
        alias: `support-device-${ctx.seed}`,
        dns: `support-device-${ctx.seed}.tailnet.invalid`,
        ip: `100.64.0.${10 + (ctx.seed % 200)}`,
        requester: `support-agent-${ctx.seed}`,
        owner: `owner-${ctx.seed}`,
        tag: 'role:support',
      };

      // Persist synthetic device facts in ctx.universeRoot.
      mkdirSync(ctx.universeRoot, { recursive: true });
      writeFileSync(
        join(ctx.universeRoot, 'device-facts.json'),
        JSON.stringify({ alias: facts.alias, dns: facts.dns, ip: facts.ip }),
      );

      // 1. Tailnet authorization boundary: missing consent -> 0 connections; explicit consent -> 1 connection.
      const audit: string[] = [];
      let authorizedConnections = 0;
      for (const consent of [false, true]) {
        const allowed = await authorizeTailnetRequest(
          { peer: facts.alias, verb: 'remote-support', args: [] },
          {
            owner: facts.owner,
            allowedNodes: [facts.alias],
            allowedTags: [facts.tag],
            consents: consent ? [facts.requester] : [],
          },
          {
            whois: async () => ({ node: facts.alias, user: facts.requester, tags: [facts.tag] }),
            audit: row => audit.push(row),
          },
        );
        if (allowed) authorizedConnections++;
        assert.equal(allowed, consent);
      }
      assert.deepEqual(audit, ['deny', 'allow']);
      assert.equal(authorizedConnections, 1);

      // 2. Real CLI remote-support connection over tailnet to synthetic viewer.
      let status = 200;
      let peers = true;
      let fail = false;
      const received: string[] = [];
      const requests: { url: string; redirect?: RequestRedirect; timed: boolean }[] = [];
      const cliAudit: string[] = [];

      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
          received.push(`${request.method} ${new URL(request.url).pathname}`);
          return new Response(null, { status });
        },
      });

      const call = async (...args: string[]) => {
        const program = new Command();
        const output: string[] = [];
        const exits: number[] = [];
        registerBrowserAnnotateCommand(program, {
          out: { log: text => output.push(text) },
          exit: code => exits.push(code),
          support: {
            probe: {
              sshHostname: async () => facts.ip,
              peers: async () => (peers ? [{ dnsName: facts.dns, ips: [facts.ip] }] : []),
            },
            fetch: Object.assign(
              async (input: string | URL | Request, init?: RequestInit) => {
                const url = String(input);
                requests.push({
                  url,
                  redirect: init?.redirect,
                  timed: init?.signal instanceof AbortSignal,
                });
                if (fail) throw new Error('synthetic transport failure');
                const target = new URL(url);
                return fetch(new URL(target.pathname + target.search, server.url), init);
              },
              { preconnect: fetch.preconnect },
            ) as typeof fetch,
            record: code => cliAudit.push(code),
            consent: () => true,
          },
        });
        await program.parseAsync(['browser', 'remote-support', '--host', facts.alias, ...args], {
          from: 'user',
        });
        return { body: JSON.parse(output[0]!), exits };
      };

      try {
        const expectedUrl = `https://${facts.dns}/bot0/bot-wall.html?screens=Support:bot0`;
        const connected = await call();
        assert.equal(connected.body.ok, true);
        assert.equal(connected.body.code, 'viewer-reachable');
        assert.equal(connected.body.mode, 'view-only');
        assert.equal(connected.body.url, expectedUrl);
        assert.deepEqual(connected.exits, []);
        assert.deepEqual(received, ['HEAD /bot0/bot-wall.html']);
        assert.equal(requests[0]?.redirect, 'error');
        assert.equal(requests[0]?.timed, true);

        const controlled = await call('--control');
        assert.equal(controlled.body.ok, true);
        assert.equal(controlled.body.mode, 'control-requested');
        assert.equal(controlled.body.url, `${expectedUrl}&control=1`);

        peers = false;
        const beforeAbsent = requests.length;
        const absent = await call();
        assert.equal(absent.body.ok, false);
        assert.equal(absent.body.code, 'tailnet-unavailable');
        assert.deepEqual(absent.exits, [1]);
        assert.equal(absent.body.url, undefined);
        assert.equal(requests.length, beforeAbsent);

        peers = true;
        status = 503;
        const unavailable = await call();
        assert.equal(unavailable.body.ok, false);
        assert.equal(unavailable.body.code, 'viewer-unavailable');
        assert.deepEqual(unavailable.exits, [1]);
        assert.equal(unavailable.body.url, undefined);

        status = 302;
        const redirected = await call();
        assert.equal(redirected.body.ok, false);

        fail = true;
        const failed = await call();
        assert.equal(failed.body.ok, false);
        assert.equal(failed.body.code, 'connection-failed');

        const beforeInvalid = requests.length;
        const invalid = await call('--host', '-oProxyCommand=bad');
        assert.equal(invalid.body.ok, false);
        assert.equal(requests.length, beforeInvalid);

        assert(cliAudit.includes('viewer-reachable'));
        assert(cliAudit.includes('tailnet-unavailable'));
        assert(cliAudit.includes('viewer-unavailable'));
        assert(cliAudit.includes('connection-failed'));

        ctx.recorder.event('rtcu.remote-support.tailnet', {
          authorizedConnections,
          deniedConnections: 0,
          viewerReachable: true,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 1,
          completed: 1,
          hints: 0,
          calls: 1,
        });
        return { ok: true };
      } finally {
        await server.stop(true);
      }
    },
  },
];

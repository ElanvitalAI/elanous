import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { simWorldScenarios as voice } from './rtcu-chat-voice-screen.js';
import { simWorldScenarios as unexpected } from './rtcu-unexpected-screen-dryrun.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-RTCU-DEMO-SCENE-4-SIM-GREEN-C1',
    title: 'C-level Scene 4 spoken task, host failover, and remote-support consent',
    async run(ctx) {
      // 1. C-level Scene 4 ("give instructions verbally") and unexpected-screen dry-run plan.
      for (const proof of [voice[0]!, unexpected[0]!]) {
        const universeRoot = join(ctx.universeRoot, proof.id, String(ctx.seed));
        mkdirSync(universeRoot, { recursive: true });
        const result = await proof.run({ ...ctx, universeRoot });
        if (!result.ok) return result;
      }

      // 2. Unreachable scenario host advances to the next host and completes.
      const hosts = [0, 1].map(index => ({
        host: `sim-c1-${ctx.seed}-${index}`,
        tags: ['os:windows', 'role:win-test', index === 0 ? 'arch:x86_64' : 'arch:arm64'],
        roles: [],
        hq: false,
        paid: false,
        paidApproved: false,
        health: 'healthy' as const,
      }));
      const head = 'b'.repeat(40);
      const root = join(ctx.universeRoot, `failover-${ctx.seed}`);
      const store = winStore(root, () => head);
      const deployed: string[] = [];
      const started: string[] = [];
      const failover = await runScenario({
        root,
        store,
        head,
        pr: ctx.seed,
        scenario: 'first-run-no-wsl',
        hosts,
        transport(host) {
          return {
            async deploy() {
              deployed.push(host);
              if (host === hosts[0]!.host) {
                throw Object.assign(Error('Synthetic unreachable transport'), { code: 'ECONNREFUSED' });
              }
            },
            async *run() {
              started.push(host);
              yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 });
            },
            async stop() { return true; },
            async fetch() { throw Error('No frames expected'); },
          };
        },
      });
      assert.deepEqual(deployed, [hosts[0]!.host, hosts[1]!.host]);
      assert.deepEqual(started, [hosts[1]!.host]);
      assert.equal(failover.result, 'needs-human');
      assert.equal(failover.reason, 'uac');
      if (failover.log) {
        const log = JSON.parse(readFileSync(join(root, winPolicy().receipt_dir, failover.log), 'utf8'));
        assert.deepEqual(log.attempts, deployed.map(host => ({ host, status: 'unavailable' })));
      }

      // 3. Shipped remote-support CLI must send no viewer request without consent.
      const facts = {
        alias: hosts[1]!.host,
        dns: `${hosts[1]!.host}.tailnet.invalid`,
        ip: `100.64.0.${30 + (ctx.seed % 200)}`,
      };
      mkdirSync(ctx.universeRoot, { recursive: true });
      writeFileSync(join(ctx.universeRoot, 'remote-support-facts.json'), JSON.stringify(facts));

      const received: string[] = [];
      const fetchCalls: string[] = [];
      const cliAudit: string[] = [];
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch(request) {
          received.push(`${request.method} ${new URL(request.url).pathname}`);
          return new Response(null, { status: 200 });
        },
      });

      const callCli = async (consent?: () => Promise<boolean> | boolean, ...extra: string[]) => {
        const program = new Command();
        const output: string[] = [];
        const exits: number[] = [];
        registerBrowserAnnotateCommand(program, {
          out: { log: text => output.push(text) },
          exit: code => exits.push(code),
          support: {
            probe: {
              sshHostname: async () => facts.ip,
              peers: async () => [{ dnsName: facts.dns, ips: [facts.ip] }],
            },
            fetch: Object.assign(
              async (input: string | URL | Request, init?: RequestInit) => {
                const url = String(input);
                fetchCalls.push(url);
                const target = new URL(url);
                return fetch(new URL(target.pathname + target.search, server.url), init);
              },
              { preconnect: fetch.preconnect },
            ) as typeof fetch,
            record: code => cliAudit.push(code),
            ...(consent ? { consent } : {}),
          },
        });
        await program.parseAsync(['browser', 'remote-support', '--host', facts.alias, ...extra], { from: 'user' });
        return { body: JSON.parse(output[0]!) as Record<string, unknown>, exits };
      };

      try {
        // Without consent (omitted in non-TTY, explicit false, and throwing consent): 0 viewer requests.
        const omitted = await callCli(undefined);
        assert.equal(omitted.body.ok, false);
        assert.equal(omitted.body.code, 'consent-denied');
        assert.deepEqual(omitted.exits, [1]);
        assert.equal(fetchCalls.length, 0);
        assert.equal(received.length, 0);

        const declined = await callCli(() => false);
        assert.equal(declined.body.ok, false);
        assert.equal(declined.body.code, 'consent-denied');
        assert.deepEqual(declined.exits, [1]);
        assert.equal(fetchCalls.length, 0);
        assert.equal(received.length, 0);

        const errored = await callCli(() => { throw new Error('prompt failed'); });
        assert.equal(errored.body.ok, false);
        assert.equal(errored.body.code, 'consent-denied');
        assert.deepEqual(errored.exits, [1]);
        assert.equal(fetchCalls.length, 0);
        assert.equal(received.length, 0);

        // Explicit consent: sends 1 HEAD request and returns viewer-reachable without claiming VNC auth.
        const expectedUrl = `https://${facts.dns}/bot0/bot-wall.html?screens=Support:bot0`;
        const approved = await callCli(() => true);
        assert.equal(approved.body.ok, true);
        assert.equal(approved.body.code, 'viewer-reachable');
        assert.equal(approved.body.mode, 'view-only');
        assert.equal(approved.body.url, expectedUrl);
        assert.deepEqual(approved.exits, []);
        assert.deepEqual(fetchCalls, [expectedUrl]);
        assert.deepEqual(received, ['HEAD /bot0/bot-wall.html']);
        assert.deepEqual(cliAudit, ['consent-denied', 'consent-denied', 'consent-denied', 'viewer-reachable']);

        ctx.recorder.event('rtcu.demo.scene4.c1', {
          deniedRequests: 0,
          approvedRequests: received.length,
          failoverAttempts: deployed.length,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 3,
          completed: 3,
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

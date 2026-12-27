import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerBrowserAnnotateCommand } from '../../../cli/browser-annotate-cli.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { winPolicy, winStore } from '../../../land-graph/win-real-machine.js';
import { authorizeTailnetRequest } from '../../../remote-helper/tailnet-helper.js';
import { simWorldScenarios as voice } from './rtcu-chat-voice-screen.js';
import { simWorldScenarios as unexpected } from './rtcu-unexpected-screen-dryrun.js';
import type { SimWorldScenario } from '../types.js';

// One release scene, two seeds. Reuse the real chat/provider and vision-planner
// proofs; inject transport failure at runScenario's production boundary.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-DEMO-SCENE-4-SIM-GREEN',
  title: 'Spoken task, host recovery, unexpected-screen draft and remote consent',
  async run(ctx) {
    for (const proof of [voice[0]!, unexpected[0]!]) {
      const universeRoot = join(ctx.universeRoot, proof.id, String(ctx.seed));
      mkdirSync(universeRoot, { recursive: true });
      const result = await proof.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }

    // Synthetic world facts: handles vary by seed, selection still uses live policy tags.
    const hosts = [0, 1].map(index => ({
      host: `sim-${ctx.seed}-${index}`, tags: ['os:windows', 'role:win-test',
        index === 0 ? 'arch:x86_64' : 'arch:arm64'],
      roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const,
    }));
    const head = 'a'.repeat(40);
    for (const mode of ['recover', 'exhausted', 'started', 'pinned'] as const) {
      const root = join(ctx.universeRoot, `failover-${ctx.seed}-${mode}`);
      const store = winStore(root, () => head);
      const deployed: string[] = [], started: string[] = [];
      const ceilings: number[] = [];
      const target = `prl:sim-${ctx.seed}`;
      const result = await runScenario({ root, store, head, pr: ctx.seed,
        scenario: 'first-run-no-wsl', hosts, ...(mode === 'pinned' ? { target } : {}),
        transport(host) {
          return {
            async deploy(steps) {
              deployed.push(host);
              ceilings.push(steps[0]!.timeout_sec);
              if (mode === 'exhausted' || mode === 'pinned' || mode === 'recover' && host === hosts[0]!.host) {
                throw Object.assign(Error('Synthetic unreachable transport'), { code: 'ECONNREFUSED' });
              }
            },
            async *run() {
              started.push(host);
              if (mode === 'started') throw Error('Synthetic disconnect after execution starts');
              // Reaching UAC proves dispatch reached the next host; never fabricate a pass receipt.
              yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 });
            },
            async stop() { return true; },
            async fetch() { throw Error('No frames expected'); },
          };
        },
      });
      assert.deepEqual(deployed, mode === 'pinned' ? [target] :
        mode === 'started' ? [hosts[0]!.host] : hosts.map(host => host.host));
      assert.deepEqual(started, mode === 'recover' ? [hosts[1]!.host] :
        mode === 'started' ? [hosts[0]!.host] : []);
      assert.equal(result.result, mode === 'recover' ? 'needs-human' : 'fail');
      assert.equal(result.reason, mode === 'recover' ? 'uac' : mode === 'started' ? 'invalid-evidence' : 'deploy');
      if (mode === 'recover') assert(ceilings[1]! > ceilings[0]!, 'fallback must recompute the architecture budget');
      if (result.log) {
        const log = JSON.parse(readFileSync(join(root, winPolicy().receipt_dir, result.log), 'utf8'));
        assert.deepEqual(log.attempts, deployed.map(host => ({ host,
          status: mode === 'started' ? 'ready' : 'unavailable' })));
      }
      ctx.recorder.event('rtcu.demo.scene4.host', { mode, attempts: deployed.length, executions: started.length, result: result.result });
    }

    // The real remote-helper authorization entry point controls the synthetic connection.
    const facts = { node: hosts[1]!.host, user: `requester-${ctx.seed}`, tags: ['role:win-test'] };
    const audit: string[] = [];
    let connections = 0;
    for (const consent of [false, true]) {
      const allowed = await authorizeTailnetRequest({ peer: facts.node, verb: 'remote-support', args: [] }, {
        owner: `owner-${ctx.seed}`, allowedNodes: [facts.node], allowedTags: facts.tags,
        consents: consent ? [facts.user] : [],
      }, { whois: async () => facts, audit: row => audit.push(row) });
      if (allowed) connections++;
      assert.equal(allowed, consent);
      assert.equal(connections, consent ? 1 : 0);
    }
    assert.deepEqual(audit, ['deny', 'allow']);

    // The shipped remote-support CLI must send no viewer request without consent.
    const viewerRequests: string[] = [];
    const cliAudit: string[] = [];
    const runSupportCli = async (consent?: () => boolean) => {
      const program = new Command();
      const output: string[] = [];
      const exits: number[] = [];
      registerBrowserAnnotateCommand(program, {
        out: { log: text => output.push(text) },
        exit: code => exits.push(code),
        support: {
          probe: {
            sshHostname: async () => `100.64.0.${20 + (ctx.seed % 200)}`,
            peers: async () => [{ dnsName: `${hosts[1]!.host}.tailnet.invalid`, ips: [`100.64.0.${20 + (ctx.seed % 200)}`] }],
          },
          fetch: Object.assign(async (input: string | URL | Request) => {
            viewerRequests.push(String(input));
            return new Response(null, { status: 200 });
          }, { preconnect: fetch.preconnect }) as typeof fetch,
          record: code => cliAudit.push(code),
          ...(consent ? { consent } : {}),
        },
      });
      await program.parseAsync(['browser', 'remote-support', '--host', hosts[1]!.host], { from: 'user' });
      return { body: JSON.parse(output[0]!) as Record<string, unknown>, exits };
    };
    const deniedCli = await runSupportCli(() => false);
    assert.equal(deniedCli.body.ok, false);
    assert.equal(deniedCli.body.code, 'consent-denied');
    assert.deepEqual(deniedCli.exits, [1]);
    assert.equal(viewerRequests.length, 0);
    const allowedCli = await runSupportCli(() => true);
    assert.equal(allowedCli.body.ok, true);
    assert.equal(allowedCli.body.code, 'viewer-reachable');
    assert.deepEqual(allowedCli.exits, []);
    assert.equal(viewerRequests.length, 1);
    assert.deepEqual(cliAudit, ['consent-denied', 'viewer-reachable']);

    ctx.recorder.event('rtcu.demo.scene4.consent', { deniedConnections: 0, approvedConnections: connections });
    return { ok: true };
  },
}];

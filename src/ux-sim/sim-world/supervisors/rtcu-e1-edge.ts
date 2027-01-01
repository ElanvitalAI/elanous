// Shared E1 verification for RTCU scenes:
// 1. Unreachable scenario host falls back to the next host
// 2. Unexpected screen produces only a dry-run plan with zero execution
// 3. Remote support makes zero connections without consent
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { runnerPolicy } from '../../../land-graph/win-receipt-runner-policy.js';
import { runScenario } from '../../../land-graph/win-scenario-runner.js';
import { authorizeTailnetRequest } from '../../../remote-helper/tailnet-helper.js';
import { replay } from '../desktop/rtcu-real-machine-spike.js';
import type { SimWorldScenarioContext } from '../types.js';

/** Verify the three RTCU E1 safety edges against the real scenario runner and tailnet authorization kernel. */
export async function verifyRtcuE1(ctx: SimWorldScenarioContext): Promise<void> {
  const e1Root = join(ctx.universeRoot, `rtcu-e1-seed-${ctx.seed}`);
  const failoverRoot = join(e1Root, 'failover');
  const dryRunRoot = join(e1Root, 'dryrun');
  mkdirSync(failoverRoot, { recursive: true });
  mkdirSync(dryRunRoot, { recursive: true });

  // 1. Unreachable scenario host falls back to the next host.
  const policy = runnerPolicy();
  const hosts = [0, 1].map(slot => ({
    host: `sim-${ctx.seed}-${slot}`, health: 'healthy' as const, roles: [],
    tags: [policy.host_tag, `role:${policy.host_role}`], hq: false, paid: false, paidApproved: false,
  }));
  const store = winStore(failoverRoot, () => 'b'.repeat(40));
  const probes: string[] = [];
  const deployments: string[] = [];
  let selectedDir = '';
  const failover = await runScenario({
    root: failoverRoot, store, head: 'a'.repeat(40), scenario: 'first-run-no-wsl', hosts, pr: 910 + ctx.seed,
    transport(host, dir) {
      return {
        async probe() {
          probes.push(host);
          if (host === hosts[0]!.host) throw new Error('synthetic disconnect');
        },
        async deploy() { deployments.push(host); selectedDir = dir; },
        async *run() { yield JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 1 }); },
        async stop() { return true; },
        async fetch() { throw new Error('no artifacts expected'); },
      };
    },
  });
  assert.deepEqual(probes, hosts.map(h => h.host), `expected probes=${JSON.stringify(hosts.map(h => h.host))}, observed=${JSON.stringify(probes)}`);
  assert.deepEqual(deployments, [hosts[1]!.host], `expected failover deployment to [${hosts[1]!.host}], observed=${JSON.stringify(deployments)}`);
  assert.equal(failover.result, 'needs-human');
  assert.deepEqual(JSON.parse(readFileSync(join(selectedDir, 'preflight.json'), 'utf8')),
    [{ slot: 0, reachable: false }, { slot: 1, reachable: true }]);

  // 2. Unexpected screen produces only a dry-run plan with zero execution.
  const frame = await sharp({ create: { width: 2, height: 1, channels: 3, background: 'white' } }).png().toBuffer();
  const sha256 = createHash('sha256').update(frame).digest('hex');
  const rows = [
    { id: 'install', result: 'pass', install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 2 } },
    { id: 'first-window', result: 'pass' },
    { id: 'no-wsl', result: 'fail' },
  ];
  const input = replay(dryRunRoot, 920 + ctx.seed, rows.map(row => JSON.stringify({ ...row, ms: 5, sha256 })));
  const steps = rows.map(({ id }, i) => ({ id, start_ms: i * 5, end_ms: i * 5 + 5, frames: null, masks: [] }));
  Object.assign(steps[2]!, {
    snapshot_source: 'window',
    masks: [{ kind: 'password', rect: [10, 20, 11, 21] }],
    vision: { origin: [10, 20], tree: { role: 'Window', children: [{ role: 'Edit', value: 'private-value', children: [] }] } },
  });
  let planDir = '';
  let replayed = false;
  let replayRuns = 0;
  const dryRun = await runScenario({
    ...input,
    transport(host, folder) {
      planDir = folder;
      const device = input.transport(host, folder);
      return {
        async deploy(script, settings) {
          if (replayed) replayRuns++;
          await device.deploy(script, settings);
        },
        async *run() {
          if (replayed) replayRuns++;
          replayed = true;
          yield* device.run();
        },
        async stop() { return true; },
        async fetch(files) {
          for (const file of files) {
            writeFileSync(join(folder, file), file === 'timeline.json' ? JSON.stringify({ reason: 'recording-unavailable', steps }) : frame);
          }
        },
      };
    },
    guardianVision: {
      available: () => true,
      async *chat() {
        yield '{"action":"send","x":1,"y":0,"irreversible":false}';
      },
    },
  });
  assert.equal(dryRun.result, 'fail');
  assert.equal(dryRun.plan?.status, 'draft', `expected dry-run plan status=draft, observed=${dryRun.plan?.status}`);
  assert.equal(replayRuns, 0, `expected 0 executions for unexpected screen, observed=${replayRuns}`);
  const drafts = readdirSync(planDir).filter(file => file.endsWith('.yaml'));
  assert.equal(drafts.length, 1, `expected 1 dry-run plan yaml, observed=${drafts.length}`);

  // 3. Remote support makes zero connections without consent.
  const identity = { node: hosts[1]!.host, user: `support-${ctx.seed}`, tags: hosts[1]!.tags };
  const access = { owner: `owner-${ctx.seed}`, allowedNodes: [identity.node], allowedTags: identity.tags, consents: [] as string[] };
  const audit: string[] = [];
  let connections = 0;
  const connect = async () => {
    if (await authorizeTailnetRequest({ peer: identity.node, verb: 'remote-support', args: [] }, access,
      { whois: async () => identity, audit: verdict => audit.push(verdict) })) {
      connections++;
    }
  };
  await connect();
  assert.equal(connections, 0, `expected 0 remote-support connections without consent, observed=${connections}`);
  access.consents.push(identity.user);
  await connect();
  assert.equal(connections, 1, `expected 1 remote-support connection with consent, observed=${connections}`);
  assert.deepEqual(audit, ['deny', 'allow']);

  ctx.recorder.event('rtcu.e1.edge', { fallback: true, dryRunPlanStatus: dryRun.plan?.status, replayRuns, unconsentedConnections: 0, consentedConnections: connections });
}

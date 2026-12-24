import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadGrantPolicy, sha256 } from '../../../kit/compute-grant/policy.js';
import { expectSpot, spotSeat } from '../../../kit/compute-grant/spot.js';
import { pullPolicy, spotJobs, type SpotJob } from '../../../kit/compute-grant/spot-jobs.js';
import { isolatedLimit, risks } from '../../../kit/compute-grant/spot-risk.js';
import { GrantStore } from '../../../kit/compute-grant/store.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import {
  emptyFleet,
  loadFleet,
  loadSpotPolicy,
  nodeJoin,
  nodeLaunch,
  nodeOnboard,
  nodeWatch,
  offerArg,
  saveFleet,
  transportArgs,
  type SpotDeps,
  type SpotWorker,
} from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

function fail(reason: string, data: unknown): SimWorldScenarioOutcome {
  return { ok: false, reason, diff: JSON.stringify(data) };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'spot-high-risk-gateway-pool');
  mkdirSync(root, { recursive: true });
  const policy = loadSpotPolicy();
  const aws = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot');
  if (!aws || !policy.gateway) return fail('missing-aws-or-gateway-policy', { hasAws: Boolean(aws), hasGateway: Boolean(policy.gateway) });

  // 1. Class window cap: during class window, isolatedLimit returns class_max_cells (1); outside, max_cells (2).
  const inClassAt = Date.parse('2026-12-23T00:00:00Z');
  const afterClassAt = Date.parse('2027-01-07T00:00:00Z');
  const inLimit = isolatedLimit(inClassAt);
  const outLimit = isolatedLimit(afterClassAt);
  if (inLimit !== 1 || outLimit < inLimit) return fail('class-window-cap', { inLimit, outLimit });

  // 2. High-risk routing: external-pr, customer-code, untrusted-goal route to 'high-risk' before any cell exists.
  const deskRoot = join(root, 'desk');
  mkdirSync(deskRoot, { recursive: true });
  const head = 'a'.repeat(40);
  const store = liveDeskStore(deskRoot);
  const kinds = loadJobKinds();
  for (const [idx, risk] of risks.entries()) {
    const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(1234 + idx), head, risk } }, inClassAt);
    store.write({ ...job, status: 'running', host: 'sim', startedAt: new Date(inClassAt).toISOString() });
    let sent: Record<string, unknown> | undefined;
    runJobOnce(deskRoot, job.key, () => inClassAt, {
      expectedAttempt: 1,
      pregateBoundary: {
        seatState: deskRoot,
        pull: false,
        runner: {
          local: () => ({ rc: 0, stdout: head, stderr: '' }),
          ssh: () => { throw Error('Unexpected SSH on high-risk route'); },
        },
        gateway: {
          enqueue(_, input) { sent = input as unknown as Record<string, unknown>; },
          result() { throw Error('Unexpected poll'); },
        },
      },
    });
    if (sent?.risk !== risk || sent?.target !== 'high-risk' || sent?.kind !== 'pregate') {
      return fail('high-risk-routing', { risk, sent });
    }
  }

  // 3. Isolated provisioning: tailnet 0, egress = grant relay + GCS only, no SSH, IMDSv2 seat registration.
  const gwRoot = join(root, 'gateway');
  mkdirSync(join(gwRoot, 'spot-workers'), { recursive: true });
  const now = new Date(inClassAt);
  writeFileSync(join(gwRoot, 'spot-workers', 'facts.json'), JSON.stringify({
    at: now.toISOString(), monthSpendUsd: 0, spotMonthUsd: 0, leases: [], load: {}, autoscale: null,
  }));
  const prefixes = { relay: 'pl-a', github: 'pl-b', npm: 'pl-c', bun: 'pl-d', gcs: 'pl-e' };
  Object.assign(policy.gateway, { admin: 'sim-admin', isolated_group: 'sg-ab', group: 'sg-ab', family: 'clean', prefixes });

  let launchArg: Record<string, unknown> | undefined;
  const dLaunch = {
    root: gwRoot,
    policy,
    now,
    replacementStage: 'high-risk',
    newHost: () => 'spot-sim-cell',
    newWorkHold: () => null,
    meter: () => {},
    ratesTsv: () => '',
    spot(step: string, _: string, args: Record<string, unknown>) {
      if (step === 'launch') launchArg = args;
      return { status: 0, stdout: JSON.stringify({ usd: 0.01, score: 9, instanceId: 'i-12345678' }), stderr: '' };
    },
  } as unknown as SpotDeps;

  const launched = await nodeLaunch(dLaunch, aws);
  if (launched.outcome !== 'ok' || !launchArg || launchArg.transport !== 'gateway') {
    return fail('isolated-node-launch', { launched, launchArg });
  }
  const rolesOf = (host: string) => loadFleet(gwRoot).workers.find(w => w.host === host)?.roles;
  if (rolesOf('spot-sim-cell')?.includes('fleet-goal')) return fail('isolated-takes-goals', rolesOf('spot-sim-cell'));
  const second = await nodeLaunch(dLaunch, aws);
  if (second.outcome !== 'none') return fail('isolated-class-cap-launch', second);

  const file = (name: string) => join(gwRoot, name);
  const read = (name: string) => readFileSync(file(name), 'utf8');
  const fake = (name: string, body: string) => writeFileSync(file(name), '#!/bin/bash\nset -eu\n' + body + '\n', { mode: 0o700 });
  fake('ssh', 'echo "$*" >> "$HOME/ssh.log"\n[[ "$*" == *" sim-admin "* ]] || exit 1\nif [[ "$*" == *" spot expect" ]]; then cat > "$HOME/seat"; fi');
  fake('tailscale', 'touch "$HOME/tailnet"; exit 1');
  fake('aws', `case "$2" in
    get-caller-identity) echo 111111111111 ;;
    describe-security-groups) cat "$HOME/group" ;;
    describe-images) echo ami-test ;;
    run-instances) echo "$*" > "$HOME/request"
      for a in "$@"; do case "$a" in file://*) cp "\${a#file://}" "$HOME/boot";; esac; done
      echo i-12345678 ;;
    wait|describe-instances) : ;;
    *) exit 2 ;;
  esac`);

  const runActuator = (ids: string[]) => {
    writeFileSync(file('group'), JSON.stringify({
      SecurityGroups: [{
        IpPermissions: [],
        IpPermissionsEgress: [{
          IpProtocol: 'tcp', FromPort: 443, ToPort: 443, IpRanges: [], Ipv6Ranges: [], UserIdGroupPairs: [],
          PrefixListIds: ids.map(PrefixListId => ({ PrefixListId })),
        }],
      }],
    }));
    return spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'spot-sim-cell', JSON.stringify(launchArg)], {
      env: { ...process.env, HOME: gwRoot, TMPDIR: gwRoot, ELANOUS_CLOUD_CLI_DIR: gwRoot },
      encoding: 'utf8',
    });
  };

  if (runActuator(['pl-a', 'pl-e', 'pl-b']).status !== 2) return fail('widened-sg-not-rejected', {});
  const actOk = runActuator(['pl-a', 'pl-e']);
  if (actOk.status !== 0) return fail('isolated-actuator-launch', { status: actOk.status, stderr: actOk.stderr });

  const boot = read('boot');
  if (/tailscale|authorized_keys|presign|github|registry\.npm/.test(boot) || !boot.includes('grant spot-cell')) {
    return fail('isolated-boot-script', { hasTailscale: /tailscale/.test(boot), hasSpotCell: boot.includes('grant spot-cell') });
  }
  const seatExpect = JSON.parse(read('seat')) as { pool?: string; instanceId?: string };
  if (seatExpect.pool !== 'high-risk' || seatExpect.instanceId !== 'i-12345678') {
    return fail('isolated-seat-expect', seatExpect);
  }
  if (read('ssh.log').includes('spot-sim-cell')) return fail('ssh-to-worker', read('ssh.log'));

  fake('getent', 'if [[ $1 == group ]]; then echo s:x:123:; else printf "10.1.2.3 STREAM\\n1.2.3.4 STREAM\\n"; fi');
  fake('nft', 'cat > "$HOME/rules"');
  const firewall = boot.split("<<'FIREWALL'\n")[1]?.split('\nFIREWALL')[0]?.replace('/run/spot-egress.seen', file('seen')) ?? '';
  const fwRes = spawnSync('bash', [], { input: firewall, env: { ...process.env, PATH: gwRoot + ':' + process.env.PATH, HOME: gwRoot }, encoding: 'utf8' });
  if (fwRes.status !== 0) return fail('firewall-script', fwRes.stderr);
  const rules = read('rules');
  if (!rules.includes('hook output priority filter; policy drop') || !rules.includes('meta skgid 123 ip daddr 169.254.169.254')) {
    return fail('firewall-rules', rules);
  }

  // 4. Gateway join / onboard / heartbeat / loss without tailnet.
  const worker: SpotWorker = {
    ...aws,
    offerId: aws.id,
    host: 'spot-sim-cell',
    stage: 'high-risk',
    state: 'joining',
    transport: 'gateway',
    roles: ['pregate', 'review', 'test-shard'],
    hourlyUsd: 0,
    launchedAt: now.toISOString(),
    stateAt: now.toISOString(),
    instanceId: 'i-12345678',
    publicIp: null,
    tailnetIp: null,
  };
  let ready = true;
  const dOps = {
    root: gwRoot,
    policy,
    now,
    facts: {},
    spot(_step: string, _: string, arg: Record<string, unknown>) {
      if (arg.transport !== 'gateway') throw Error('transport lost');
      return { status: 0, stdout: JSON.stringify({ ready, heartbeat: +now, state: 'running' }), stderr: '' };
    },
  } as unknown as SpotDeps;
  saveFleet(dOps, { ...emptyFleet(), workers: [worker] });
  if ((await nodeJoin(dOps, 'spot-sim-cell')).outcome !== 'ok') return fail('gateway-join', {});
  if ((await nodeOnboard(dOps, 'spot-sim-cell')).outcome !== 'ok') return fail('gateway-onboard', {});
  if (loadFleet(gwRoot).workers[0]?.tailnetIp !== null || loadFleet(gwRoot).workers[0]?.state !== 'ready') {
    return fail('gateway-ready-state', loadFleet(gwRoot).workers[0]);
  }
  ready = false;
  await nodeWatch(dOps);
  if (loadFleet(gwRoot).workers[0]?.state !== 'failed') return fail('gateway-watch-loss', loadFleet(gwRoot).workers[0]);

  // 5. Grant admission binding verified identity documents to seat, isolated_claims, and class window cap.
  const grantStore = new GrantStore(':memory:');
  try {
    let simNow = inClassAt;
    const spotPolicy = loadGrantPolicy().spot!;
    const limits = pullPolicy(spotPolicy);
    const jobs = spotJobs(grantStore.db, limits, () => simNow);
    const region = Object.keys(spotPolicy.certificates)[0]!;
    const owner = (n: number, pool: string) => {
      const instanceId = 'i-' + String(n).repeat(8);
      const token = 'est_' + sha256(instanceId);
      expectSpot(grantStore.db, spotPolicy, { instanceId, pool, region, accountId: '1'.repeat(12), roles: ['test-shard'] }, simNow);
      grantStore.db.run('UPDATE expected_cells SET token_sha256=?,expires=? WHERE instance=?', [sha256(token), simNow + spotPolicy.ttl, instanceId]);
      const seat = spotSeat(grantStore.db, new Request('https://sim.invalid', { headers: { authorization: 'Bearer ' + token } }), spotPolicy, simNow)!;
      return { ...seat, seat: instanceId, host: instanceId };
    };
    const ordinary = owner(1, 'shared');
    const a = owner(2, 'high-risk');
    const b = owner(3, 'high-risk');
    const baseJob: SpotJob = {
      id: 'ordinary', kind: 'test-shard', host: a.host, ref: 'main', head: 'b'.repeat(40),
      policyHash: sha256('p'), sha256: sha256('b'), version: 'sim', steps: [{}],
      deadline: simNow + spotPolicy.ttl, budget: spotPolicy.ttl, bundle_url: 'https://sim.invalid/job',
    };
    jobs.admin('enqueue', baseJob);
    if (jobs.lease(a, a.roles) !== null) return fail('high-risk-leased-ordinary', {});
    for (const risk of risks) jobs.admin('enqueue', { ...baseJob, id: risk, risk, host: ordinary.host });
    if (jobs.lease(ordinary, ordinary.roles) !== null) return fail('ordinary-leased-high-risk', {});
    const firstLease = jobs.lease(a, a.roles);
    if (firstLease?.id !== 'external-pr') return fail('first-high-risk-lease', firstLease);
    if (jobs.lease(b, b.roles) !== null) return fail('class-cap-exceeded', {});
    simNow += limits.ttl;
    const secondLease = jobs.lease(b, b.roles);
    if (secondLease?.id !== 'external-pr') return fail('retry-high-risk-lease', secondLease);
    simNow += limits.ttl;
    if (jobs.lease(a, a.roles) !== null) return fail('spent-seat-reused', {});
  } finally {
    grantStore.close();
  }

  ctx.recorder.event('spot-high-risk-gateway-pool', { inLimit, outLimit, host: 'spot-sim-cell' });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SPOT-HIGH-RISK-GATEWAY-POOL',
  title: 'High-risk jobs route to isolated gateway pool with zero tailnet, relay/GCS egress, verified seat, and class cap',
  run,
}];

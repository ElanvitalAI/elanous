import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { livePaths, livePorts, loadLandTrainPolicyFile, runShard } from '../../../land-graph/train/live.js';
import { createTscSlotReserve, loadLandChecksPolicy } from '../../../land-graph/land-checks-remote.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { editFactsPolicy, emptyFleet, loadSpotPolicy, nodeHand, nodeOnboard, retagFactsRow, saveFleet, syncSpotRowTags, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export async function replaySpotGateRam(universe: string) {
  // 12-13 fleet shapes, plus a measured host on each side of the 41 GiB admission boundary.
  const hosts = [
    { host: 'spot-c8g-16', type: 'c8g.2xlarge', ramGiB: 16 },
    { host: 'spot-short-40', type: 'r7g.2xlarge', ramGiB: 40 },
    { host: 'spot-floor-41', type: 'r7g.2xlarge', ramGiB: 41 },
    { host: 'spot-r7g-64', type: 'r7g.2xlarge', ramGiB: 64 },
  ];
  const world = spotWorld(universe, {
    lease: async () => ({ ok: true, detail: 'Fixture lease' }),
    readBatch: () => JSON.stringify({
      plan: { slots: { slots: 2 } },
      envelopes: [{ id: 'RAM-FLOOR-FIXTURE', state: 'done', summary: 'https://example.invalid/pull/777' }],
    }),
  });
  const stateRoot = join(universe, 'train-state');
  const tools = join(universe, 'tools');
  const bin = join(universe, 'bin');
  const policyFile = join(universe, 'world-policy.json');
  const ledgerPath = join(universe, 'world.jsonl');
  const env = {
    RESOURCE_FACTS_POLICY: policyFile, RESOURCE_FACTS_LEDGER: ledgerPath,
    PATH: `${bin}:${process.env.PATH}`,
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
    const base = world.deps();
    const policy = loadSpotPolicy();
    const d = {
      ...base, policy, worldLedgerPath: ledgerPath,
      onboardSafety: { sourceTree: base.onboardSafety?.sourceTree },
      res: (step: string, host: string, tag: string) => step === 'detect'
        ? { status: 0, stdout: JSON.stringify({ os: 'linux-ubuntu', cpus: 8, ramGiB: hosts.find(row => row.host === host)?.ramGiB, container: 'docker', wsl: false }), stderr: '' }
        : base.res(step, host, tag),
      facts: {
        ...base.facts,
        register: (host: string, row: Record<string, unknown>) => editFactsPolicy(policyFile, rows => { rows[host] = row; }),
        retag: (host: string, tags: readonly string[], stripGate?: boolean) => retagFactsRow(policyFile, host, tags, stripGate),
      },
    };
    const workers = hosts.map(({ host, type }): SpotWorker => {
      const offer = policy.offers.find(row => row.type === type && row.market === 'spot')!;
      return { host, type, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone,
        instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.2, state: 'onboarding',
        launchedAt: d.now.toISOString(), stateAt: d.now.toISOString() };
    });
    saveFleet(d, { ...emptyFleet(), workers });
    const onboard = await nodeOnboard(d);
    const roles = () => {
      const facts = resourceFacts({ fresh: true });
      return hosts.map(({ host }) => facts.hosts.find(row => row.host === host)?.roles);
    };
    const onboardRoles = roles();

    // Replay the old guardian rows, with gate on every ready Spot and RAM only in the onboarding ledger.
    saveFleet(d, { ...world.fleet(), workers: world.fleet().workers.map(({ ramGiB: _ram, ...row }) => row) });
    editFactsPolicy(policyFile, rows => {
      for (const { host } of hosts) rows[host] = { ...rows[host] as object, roles: ['gate', 'test'] };
    });
    syncSpotRowTags(d);
    const reconciledRoles = roles();
    const handProof = await nodeHand(d, 'hand-proof', 'spot-c8g-16', 'ram-floor-fixture');
    const c8gHandRoles = roles()[0];

    // The local device answers the remote command. The actual train dispatch chooses the host and writes train.jsonl.
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'zsh'), '#!/bin/sh\n[ "${1##*/}" = enqueue-tsc-preflight.sh ] && [ -n "$LAND_TSC_HOSTS" ]\n', { mode: 0o755 });
    // HOST-READINESS-GATE: onboarding alone no longer admits a new relay host.
    // This RAM scene supplies a fresh successful synthetic readiness sweep.
    const readyAt = new Date();
    // PLACEMENT-BY-ACTION also requires measured capacity at dispatch time.
    recordWorldEvents(hosts.map(({ host, ramGiB }) => ({
      event: 'world-actor' as const, at: readyAt.toISOString(), by: 'loop:guardian',
      actor: { id: `vm:${host}`, kind: 'vm' as const, mode: 'owner' as const, host,
        meta: { load1: 0, ncpu: 8, memAvailGb: ramGiB, factsAt: readyAt.toISOString() } },
    })), ledgerPath);
    liveWriteRows(resourceFacts({ fresh: true }).hosts.filter(row => hosts.some(host => host.host === row.host)).map(row => ({
      host: row.host,
      row: { at: readyAt.toISOString(), verdict: 'ready' as const, failed: [],
        passed: ['base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld',
          'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity'],
        probeHealthRevision: row.registryHealthRevision },
    })), ledgerPath, readyAt);
    const ledgerFile = join(stateRoot, 'land-graph', 'train.jsonl');
    const trainPolicy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const paths = { ...livePaths(), stateRoot, tools, ledgerFile };
    const ports = livePorts(trainPolicy, paths);
    const shards = ports.shards!;
    const spotHosts = new Set(hosts.map(row => row.host));
    const pool = (await shards.pool()).filter(row => spotHosts.has(row.host));
    // Exercise each admitted boundary in a single-host snapshot. The live lane
    // allocator shares a lone gate; with both visible it reserves one for main.
    // Both distinct host attempts below remain required, including the RAM floor.
    const facts = resourceFacts({ fresh: true }).hosts;
    const slots = loadLandChecksPolicy().slots ?? null;
    const slotReserve = createTscSlotReserve({
      slots: slots!,
      hostKind: () => 'gate-spot',
      probe: async host => {
        const ram = hosts.find(row => row.host === host)?.ramGiB;
        return ram === undefined ? { status: 1, stdout: '' }
          : { status: 0, stdout: `${ram * 1048576}\n${ram * 1048576}\n0\n0\n` };
      },
    });
    const results = await Promise.all(pool.map(async row => (await runShard(paths, trainPolicy, 'tsc', row,
      'test-merge', 'test-main', [], undefined, undefined, {
        excluded: new Set(pool.filter(other => other.host !== row.host).map(other => other.host)),
        resources: { facts: facts.filter(fact => fact.host === row.host), ranked: [row.host], slots }, slotReserve,
      })).verdict));
    const attempts = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { event: string; shard: string; host: string })
      .filter(row => row.event === 'train.shard-attempt' && row.shard === 'tsc').map(row => row.host).sort();
    return { onboard: onboard.outcome, onboardRoles, reconciledRoles, handProof: handProof.outcome, c8gHandRoles, results, attempts };
  } finally {
    world.restoreEnv();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

export const expectedSpotGateRam: Awaited<ReturnType<typeof replaySpotGateRam>> = {
  onboard: 'ok',
  onboardRoles: [['test'], ['test'], ['gate', 'test', 'test-shard'], ['gate', 'test', 'test-shard']],
  reconciledRoles: [['test'], ['test'], ['gate', 'test', 'test-shard'], ['gate', 'test', 'test-shard']],
  handProof: 'ok',
  c8gHandRoles: ['hand', 'test'],
  results: ['green', 'green'],
  attempts: ['spot-floor-41', 'spot-r7g-64'],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-GATE-RAM-FLOOR',
  title: 'Spot onboarding uses the TSC RAM floor plus headroom',
  async run(ctx) {
    const observed = await replaySpotGateRam(ctx.universeRoot);
    ctx.recorder.event('spot-gate-ram-floor', observed);
    return JSON.stringify(observed) === JSON.stringify(expectedSpotGateRam)
      ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expectedSpotGateRam)}, got ${JSON.stringify(observed)}` };
  },
}];
